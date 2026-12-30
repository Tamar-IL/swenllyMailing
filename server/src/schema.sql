-- One database, many studios. Every table that belongs to a studio carries tenant_id, and row-level security
-- hides every other studio's rows from the role the application works as. Safe to run again.
do $$ begin
  if not exists (select from pg_roles where rolname = 'laiby_app') then create role laiby_app nologin; end if;
  execute format('grant laiby_app to %I', current_user);
end $$;

create table if not exists tenants (
  id text primary key, name text not null, handle text not null unique check (handle ~ '^[a-z0-9][a-z0-9-]{0,28}[a-z0-9]$'),
  owner_email text not null unique, created_at timestamptz not null default now());

-- A code belongs to the browser that asked for it, so a stranger cannot use up the owner's tries.
create table if not exists login_codes (browser text primary key, email text not null, ip text not null, hash text not null, tries int not null default 0, created_at timestamptz not null, expires_at timestamptz not null);
create index if not exists login_codes_email on login_codes (email, created_at);
create table if not exists sessions (hash text primary key, tenant_id text not null references tenants on delete cascade, expires_at timestamptz not null);

-- One person, whatever number of businesses they belong to. owner_email of a business is only where its notices go.
alter table tenants drop constraint if exists tenants_owner_email_key;
-- self: opened from the sign-in screen, so it starts with a daily limit; trusted lifts it. paused_at: no mail to many leaves. cleared_at: what happened before does not count again.
alter table tenants add column if not exists self boolean not null default false, add column if not exists trusted boolean not null default false, add column if not exists paused_at timestamptz, add column if not exists paused_why text, add column if not exists cleared_at timestamptz, add column if not exists opened_from text;
-- The package. Without one (null) nothing is limited: whoever runs Laiby, and businesses it opened itself. The rules: app/src/data/plans.ts
alter table tenants add column if not exists plan text check (plan in ('free', 'business', 'pro')), add column if not exists tier int not null default 0, add column if not exists trial_until timestamptz;
-- What whoever runs Laiby turned on for everyone.
create table if not exists switches (name text primary key, is_on boolean not null);
-- A person who proved an address and has no business yet. Lives one hour.
create table if not exists openings (hash text primary key, email text not null, name text not null default '', google_sub text, expires_at timestamptz not null);
-- stranger: asked for by an address nobody here knows. Those have a small count of their own.
alter table login_codes add column if not exists stranger boolean not null default false;
-- totp is kept locked with SECRET_KEY; totp_new waits for its first right code. totp_step is the last code used, so none works twice.
create table if not exists users (id text primary key default gen_random_uuid()::text, email text not null unique, name text not null default '', google_sub text unique, last_tenant text,
  totp text, totp_new text, totp_on timestamptz, totp_step bigint not null default 0, second_fails int not null default 0, second_locked timestamptz, second_locks int not null default 0, created_at timestamptz not null default now(), updated_at timestamptz not null default now());
alter table users add column if not exists second_locks int not null default 0;
create table if not exists passkeys (id text primary key, user_id text not null references users on delete cascade, name text not null, public_key bytea not null, counter bigint not null, transports text[] not null default '{}', created_at timestamptz not null, used_at timestamptz);
create index if not exists passkeys_user on passkeys (user_id);
create table if not exists recovery_codes (user_id text not null references users on delete cascade, hash text not null, used_at timestamptz, primary key (user_id, hash));
-- Browsers a person signed in from, so a sign-in from a new one is told to them.
create table if not exists browsers (user_id text not null references users on delete cascade, hash text not null, at timestamptz not null, primary key (user_id, hash));
-- can: a personal choice of abilities (app/src/data/roles.ts). null means what the role says.
create table if not exists members (tenant_id text not null references tenants on delete cascade, user_id text not null references users on delete cascade, role text not null check (role in ('admin', 'manager', 'staff', 'viewer')), can text[],
  created_at timestamptz not null default now(), created_by text, updated_at timestamptz not null default now(), updated_by text, primary key (tenant_id, user_id));
create index if not exists members_user on members (user_id);
create table if not exists invitations (tenant_id text not null references tenants on delete cascade, id text not null, email text not null, role text not null check (role in ('admin', 'manager', 'staff', 'viewer')), can text[],
  created_at timestamptz not null, created_by text, expires_at timestamptz not null, primary key (tenant_id, id), unique (tenant_id, email));
create index if not exists invitations_email on invitations (email);
-- second_at: when the second step was last done here. challenge belongs to one passkey question.
alter table sessions add column if not exists user_id text references users on delete cascade, add column if not exists id text unique default gen_random_uuid()::text, add column if not exists created_at timestamptz not null default now(),
  add column if not exists seen_at timestamptz not null default now(), add column if not exists agent text not null default '', add column if not exists second_at timestamptz, add column if not exists challenge text, add column if not exists challenge_at timestamptz;
delete from sessions where user_id is null;
create index if not exists sessions_user on sessions (user_id);
-- A business from before there were teams: its owner becomes its first full manager.
insert into users (email) select owner_email from tenants t where not exists (select from members m where m.tenant_id = t.id) on conflict do nothing;
insert into members (tenant_id, user_id, role) select t.id, u.id, 'admin' from tenants t join users u on u.email = t.owner_email where not exists (select from members m where m.tenant_id = t.id);

create table if not exists groups (tenant_id text not null references tenants on delete cascade, id text not null, name text not null, created_at timestamptz not null default now(), deleted_at timestamptz, primary key (tenant_id, id));
create unique index if not exists groups_name on groups (tenant_id, name) where deleted_at is null;

-- The reply to each address. audience is 'all' or a group id.
create table if not exists joins (tenant_id text not null references tenants on delete cascade, audience text not null, slug text not null, subject text not null, body text not null, primary key (tenant_id, audience));
-- Every address ever given out. An old one keeps working after a change, because it may be printed somewhere.
create table if not exists addresses (local_part text primary key, tenant_id text not null references tenants on delete cascade, audience text not null);

create table if not exists subscribers (
  tenant_id text not null references tenants on delete cascade, id text not null, email text not null, name text not null default '',
  status text not null check (status in ('active', 'removed', 'blocked')), source text not null check (source in ('mail', 'form', 'import', 'manual')),
  joined_at timestamptz not null, ended_at timestamptz, ended_by text, ended_reason text, primary key (tenant_id, id), unique (tenant_id, email));
create table if not exists memberships (tenant_id text not null, subscriber_id text not null, group_id text not null, primary key (tenant_id, subscriber_id, group_id),
  foreign key (tenant_id, subscriber_id) references subscribers on delete cascade, foreign key (tenant_id, group_id) references groups on delete cascade);

-- Proof of consent. The application can add and read, never change or delete.
create table if not exists consents (id bigint generated always as identity primary key, tenant_id text not null, subscriber_id text not null, email text not null, at timestamptz not null, source text not null, body text not null, message_id text,
  foreign key (tenant_id, subscriber_id) references subscribers on delete cascade);
create index if not exists consents_person on consents (tenant_id, subscriber_id, id);

create table if not exists inbound (tenant_id text not null references tenants on delete cascade, id text not null, at timestamptz not null, sender text not null, name text not null default '', audience text not null, body text, outcome text not null, reason text, verified boolean not null default false, primary key (tenant_id, id));
create index if not exists inbound_recent on inbound (tenant_id, at);

create table if not exists outbox (
  id bigint generated always as identity primary key, tenant_id text references tenants on delete cascade, subscriber_id text, kind text not null,
  mail jsonb not null, status text not null default 'queued' check (status in ('queued', 'sending', 'sent', 'failed', 'cancelled')),
  tries int not null default 0, next_at timestamptz not null, provider_id text, error text, created_at timestamptz not null default now());
create index if not exists outbox_due on outbox (next_at) where status in ('queued', 'sending');
create index if not exists outbox_provider on outbox (provider_id) where provider_id is not null;

-- A mail to many people. content is what the owner approved; it never changes once the send starts. results is counted from deliveries, again whenever dirty is set.
create table if not exists campaigns (
  tenant_id text not null references tenants on delete cascade, id text not null, title text not null, status text not null check (status in ('draft', 'scheduled', 'sending', 'sent')),
  archived boolean not null default false, audience text not null, audience_name text, subject text not null, content jsonb not null, at timestamptz, missed timestamptz,
  updated_at timestamptz not null, results jsonb, dirty boolean not null default false, primary key (tenant_id, id), check (status = 'draft' or at is not null));
create index if not exists campaigns_due on campaigns (at) where status in ('scheduled', 'sending');
create index if not exists campaigns_dirty on campaigns (tenant_id, id) where dirty;
-- The send log: one row per person and campaign, so nobody can get the same mail twice. key goes to the provider with every try and comes back with every report.
create table if not exists deliveries (
  tenant_id text not null, campaign_id text not null, subscriber_id text not null, key uuid not null default gen_random_uuid() unique, email text not null default '',
  status text not null default 'queued' check (status in ('queued', 'sending', 'sent', 'delivered', 'bounced', 'failed', 'cancelled')),
  -- unsure: an earlier try may have gone out, so its key must stay.
  tries int not null default 0, next_at timestamptz not null, first_at timestamptz, unsure boolean not null default false, sent_at timestamptz, provider_id text, error text, replied_at timestamptz, left_at timestamptz, spam_at timestamptz,
  primary key (tenant_id, campaign_id, subscriber_id), foreign key (tenant_id, campaign_id) references campaigns on delete cascade, foreign key (tenant_id, subscriber_id) references subscribers on delete cascade);
create index if not exists deliveries_due on deliveries (tenant_id, campaign_id, next_at) where status in ('queued', 'sending');
create index if not exists deliveries_sent on deliveries (tenant_id, sent_at) where sent_at is not null;
create index if not exists deliveries_person on deliveries (tenant_id, subscriber_id, sent_at desc);
-- Pictures inside mail. The id is random, because anyone who has it can see the picture.
create table if not exists media (id text primary key, tenant_id text not null references tenants on delete cascade, hash text not null, type text not null, bytes bytea not null, created_at timestamptz not null, unique (tenant_id, hash));

-- Files people ask for by mail. code is the random part of the address, and the only thing that says which file is meant. A deleted file keeps its row and loses its bytes.
create table if not exists files (tenant_id text not null references tenants on delete cascade, id text not null, code text not null unique check (code ~ '^[a-z2-7]{16}$'), title text not null, name text not null, size int not null, bytes bytea, created_at timestamptz not null, updated_at timestamptz not null, deleted_at timestamptz, primary key (tenant_id, id));
-- Who asked for what, and what was decided. pass is what a person who is not on the list must send back, once; only its fingerprint is kept.
create table if not exists file_requests (tenant_id text not null, id text not null, file_id text not null, email text not null, name text not null default '', at timestamptz not null, verified boolean not null, outcome text not null, reason text, pass text, used_at timestamptz, outbox_id bigint,
  primary key (tenant_id, id), foreign key (tenant_id, file_id) references files on delete cascade);
create index if not exists file_requests_recent on file_requests (tenant_id, at);

-- A studio's own domain. proof is what must stand in its DNS, so nobody can connect a domain that is not theirs. lines are the records the owner has to add.
create table if not exists domains (tenant_id text not null references tenants on delete cascade, domain text not null, status text not null check (status in ('waiting', 'active', 'lost', 'off')), proof text not null, lines jsonb not null default '[]', routed boolean not null default false,
  fails int not null default 0, created_at timestamptz not null, checked_at timestamptz, active_at timestamptz, primary key (tenant_id, domain));
create unique index if not exists domains_active on domains (domain) where status in ('active', 'lost');
create unique index if not exists domains_current on domains (tenant_id) where status <> 'off';

-- What an owner wrote to the people who run Laiby. Kept here too, so a mail that fails does not lose it.
create table if not exists support (tenant_id text not null references tenants on delete cascade, id text not null, at timestamptz not null, page text not null default '', body text not null, primary key (tenant_id, id));

alter table support add column if not exists files text[] not null default '{}', add column if not exists email text not null default '', add column if not exists name text not null default '', add column if not exists by text;
-- Tickets: every question to the people who run Laiby, from inside the app or by mail to support@. No business can read this table; only whoever runs Laiby does, through the server.
create table if not exists tickets (id text primary key, tenant_id text references tenants on delete set null, email text not null, name text not null default '', subject text not null, page text not null default '',
  status text not null default 'open' check (status in ('open', 'answered', 'closed', 'spam')), at timestamptz not null, updated_at timestamptz not null, message_id text, proven boolean not null default true);
alter table tickets add column if not exists closed_at timestamptz;
update tickets set closed_at = updated_at where status = 'closed' and closed_at is null;
create index if not exists tickets_recent on tickets (status, updated_at desc);
create table if not exists ticket_lines (id text primary key, ticket_id text not null references tickets on delete cascade, at timestamptz not null, ours boolean not null, body text not null, outbox_id bigint, doubt boolean not null default false);
-- An answer that did not reach the person puts its ticket back among those that wait.
create or replace function answer_failed() returns trigger language plpgsql as $$
begin
  update tickets set status = 'open', updated_at = now() where status in ('answered', 'closed') and id in (select ticket_id from ticket_lines where outbox_id = new.id);
  return new;
end $$;
-- Files that go with a question or an answer. One that was uploaded and not sent yet belongs to no line, and is deleted after a day. Without bytes: the time to keep it is over.
create table if not exists ticket_files (id text primary key, line_id text references ticket_lines on delete cascade, by text, name text not null, size int not null, bytes bytea, stranger boolean not null default false, at timestamptz not null);
create index if not exists ticket_files_of on ticket_files (line_id);
create or replace trigger answer_failed after update of status on outbox for each row when (new.kind = 'ticket' and new.status in ('failed', 'cancelled') and old.status is distinct from new.status) execute function answer_failed();
create index if not exists ticket_lines_of on ticket_lines (ticket_id, at);
create index if not exists ticket_lines_recent on ticket_lines (at) where not ours;
create index if not exists ticket_lines_mail on ticket_lines (outbox_id) where ours;
-- What a business writes becomes a ticket in the same moment, though the business itself has no access to the tickets.
create or replace function open_ticket() returns trigger language plpgsql security definer set search_path = public, pg_temp as $$
declare t text := 't' || substr(replace(gen_random_uuid()::text, '-', ''), 1, 24); n int;
begin
  insert into tickets (id, tenant_id, email, name, subject, page, at, updated_at) values (t, new.tenant_id, new.email, new.name, left(split_part(new.body, E'\n', 1), 90), new.page, new.at, new.at);
  insert into ticket_lines (id, ticket_id, at, ours, body) values (t, t, new.at, false, new.body);
  -- Only files that the same person uploaded, and that were not sent yet.
  update ticket_files set line_id = t where id = any(new.files) and "by" = new."by" and line_id is null;
  get diagnostics n = row_count;
  if n <> cardinality(new.files) then raise exception 'a file is gone' using errcode = 'LF001'; end if;
  return new;
end $$;
create or replace trigger open_ticket after insert on support for each row execute function open_ticket();

-- Notes of whoever runs Laiby about the screens themselves. They belong to no business.
create table if not exists corrections (id text primary key, user_id text not null references users on delete cascade, at timestamptz not null, page text not null default '', place jsonb not null default '{}', note text not null, done_at timestamptz);

create table if not exists audit (id bigint generated always as identity primary key, tenant_id text not null references tenants on delete cascade, at timestamptz not null default now(), actor text not null, action text not null, detail jsonb not null default '{}');
create index if not exists audit_recent on audit (tenant_id, id);

-- The bell: up to when each person looked, and what they do not want to hear about. What happened is read from audit.
create table if not exists notice_marks (tenant_id text not null references tenants on delete cascade, user_id text not null references users on delete cascade, seen_at timestamptz not null, off text[] not null default '{}', primary key (tenant_id, user_id));
-- Who added a record and who changed it last. A trigger writes it, so no route can forget: whoever acts is named in app.actor, and changes nobody made by hand leave it as it is.
create or replace function stamp() returns trigger language plpgsql as $$
declare who text := nullif(current_setting('app.actor', true), '');
begin
  if who is null then return new; end if;
  if tg_op = 'INSERT' then new.created_by := who; else new.edited_by := who; new.edited_at := now(); end if;
  return new;
end $$;
-- What was deleted stays thirty days. purged_at: gone for good, and only the name of the address is still held.
alter table groups add column if not exists deleted_by text, add column if not exists purged_at timestamptz;
alter table files add column if not exists deleted_by text;
alter table inbound add column if not exists closed_at timestamptz, add column if not exists closed_by text;
do $$ declare t text; begin
  foreach t in array array['subscribers', 'groups', 'files', 'campaigns'] loop
    execute format('alter table %I add column if not exists created_by text, add column if not exists edited_by text, add column if not exists edited_at timestamptz', t);
    execute format('create or replace trigger stamp before insert or update on %I for each row execute function stamp()', t);
  end loop;
end $$;

-- A draft is a campaign that was not sent, or a form or a flow (kind), which are never sent. doc is what is being written, history the versions before it. content stays what was approved.
-- rev counts the saves: whoever saves names the one they started from, so nobody writes over words they never saw. hand: passed on to whoever may send, or back.
alter table campaigns add column if not exists kind text check (kind in ('flow', 'form')), add column if not exists doc jsonb, add column if not exists history jsonb, add column if not exists rev int not null default 0, add column if not exists hand jsonb,
  add column if not exists created_at timestamptz not null default now(), add column if not exists deleted_at timestamptz, add column if not exists deleted_by text;
-- How many bytes the open draft takes in the list that every screen reads.
alter table campaigns add column if not exists size int not null default 0;
alter table campaigns drop constraint if exists campaigns_kind_draft; alter table campaigns add constraint campaigns_kind_draft check (kind is null or status = 'draft');

-- The business's own fields, and the views it saved. What a person has in them stands on the person, by field id.
create table if not exists fields (tenant_id text not null references tenants on delete cascade, id text not null, name text not null, type text not null check (type in ('text', 'number', 'date', 'choice', 'check')), options text[], n bigint generated always as identity, created_at timestamptz not null, deleted_at timestamptz, deleted_by text, primary key (tenant_id, id));
create unique index if not exists fields_name on fields (tenant_id, name) where deleted_at is null;
create table if not exists views (tenant_id text not null references tenants on delete cascade, id text not null, name text not null, spec jsonb not null, n bigint generated always as identity, created_at timestamptz not null, created_by text, primary key (tenant_id, id), unique (tenant_id, name));
alter table subscribers add column if not exists extra jsonb not null default '{}';
-- Pictures of people. subscribers.face says which one is shown. loose_at: since when it belongs to nobody, and a day later it is deleted.
create table if not exists faces (tenant_id text not null, id text not null, subscriber_id text not null, type text not null, bytes bytea not null, created_at timestamptz not null, loose_at timestamptz, primary key (tenant_id, id),
  foreign key (tenant_id, subscriber_id) references subscribers on delete cascade);
create index if not exists faces_person on faces (tenant_id, subscriber_id);
create index if not exists faces_loose on faces (loose_at) where loose_at is not null;
alter table subscribers add column if not exists face text;
-- Whoever asked to be erased. Only a keyed fingerprint of the address stays, so that an old file cannot bring the person back; it cannot be read without SECRET_KEY.
create table if not exists forgotten (tenant_id text not null references tenants on delete cascade, print text not null, at timestamptz not null, primary key (tenant_id, print));
-- The count of a mail outlives the person: their row stays in the send log with no address and a random id.
alter table deliveries drop constraint if exists deliveries_tenant_id_subscriber_id_fkey;
-- Every address this person had here, and then every trace of them. The application itself may never change a consent, a sent mail or the log; only this function does, inside the business that asks.
create or replace function person_mails(person text) returns setof text language sql stable as $$
  select m from (select email as m from subscribers where tenant_id = current_setting('app.tenant') and id = person union select email from consents where tenant_id = current_setting('app.tenant') and subscriber_id = person) x
  -- An address this person had before may belong to someone else by now.
  where not exists (select from subscribers s where s.tenant_id = current_setting('app.tenant') and s.email = m and s.id <> person) $$;
create or replace function erase_person(person text) returns void language plpgsql security definer set search_path = public, pg_temp as $$
declare t text := current_setting('app.tenant'); mails text[] := array(select person_mails(person));
begin
  if t = '' or not exists (select from subscribers where tenant_id = t and id = person) then return; end if;
  update outbox set mail = '{}', subscriber_id = null, status = case when status in ('queued', 'sending') then 'cancelled' else status end
    where tenant_id = t and kind not in ('invite', 'notice', 'domain', 'missed', 'try', 'test') and (subscriber_id = person or lower(mail->>'to') = any(mails) or (kind = 'forward' and exists (select from unnest(mails) m where strpos(lower(mail->>'text'), '(' || m || ')') > 0)));
  update inbound set sender = '', name = '', body = null, reason = null, outcome = 'erased' where tenant_id = t and sender = any(mails);
  update file_requests set email = '', name = '', pass = null, reason = null, outcome = case when outcome = 'asked' then 'refused' else outcome end where tenant_id = t and email = any(mails);
  update deliveries set email = '', error = null, subscriber_id = 'gone-' || gen_random_uuid(), status = case when status = 'queued' then 'cancelled' else status end where tenant_id = t and subscriber_id = person;
  update audit set detail = (detail - '{id,ids,subscriber,email,name,sender,was,now,value,reason}'::text[]) || '{"erased": true}' where tenant_id = t and split_part(action, '.', 1) not in ('member', 'second', 'login', 'notices', 'sessions', 'domain')
    and ((action in ('add', 'rename', 'address', 'setField', 'face') and detail->>'id' = person) or detail->>'subscriber' = person or detail->'ids' = jsonb_build_array(person) or detail->>'email' = any(mails) or detail->>'sender' = any(mails));
  update audit set detail = jsonb_set(detail, '{ids}', (detail->'ids') - person) where tenant_id = t and detail->'ids' ? person;
  update views set spec = jsonb_set(spec, '{rules}', (select coalesce(jsonb_agg(r), '[]') from jsonb_array_elements(spec->'rules') r where lower(trim(r->>'value')) <> all(mails)))
    where tenant_id = t and exists (select from jsonb_array_elements(spec->'rules') r where lower(trim(r->>'value')) = any(mails));
  -- The words of a mail stay the studio's own; the screen names the mails that still hold the address.
  update audit set detail = detail - '{title,note}'::text[] where tenant_id = t and action in ('newDraft', 'editDraft', 'handDraft', 'returnDraft', 'discard', 'restoreDraft', 'purgeDraft', 'plan', 'move', 'send', 'content')
    and exists (select from unnest(mails) m where strpos(lower(concat_ws(' ', detail->>'title', detail->>'note')), m) > 0);
  update campaigns set hand = hand - 'note' where tenant_id = t and exists (select from unnest(mails) m where strpos(lower(hand->>'note'), m) > 0);
  delete from faces where tenant_id = t and subscriber_id = person;
  delete from subscribers where tenant_id = t and id = person;
end $$;
revoke all on function erase_person(text) from public; grant execute on function erase_person(text) to laiby_app;

-- What Laiby was asked to write: who, when and what it cost. Never the words.
create table if not exists writings (id bigint generated always as identity primary key, tenant_id text not null references tenants on delete cascade, user_id text not null, at timestamptz not null, state text not null check (state in ('open', 'done', 'failed')), model text not null, usd numeric(10, 6) not null default 0, input int not null default 0, cached int not null default 0, output int not null default 0, ms int not null default 0);
create index if not exists writings_tenant on writings (tenant_id, at);
create index if not exists writings_at on writings (at);

do $$ declare t text; begin
  foreach t in array array['writings', 'groups', 'joins', 'addresses', 'subscribers', 'memberships', 'consents', 'inbound', 'outbox', 'audit', 'campaigns', 'deliveries', 'media', 'files', 'file_requests', 'domains', 'support', 'members', 'invitations', 'notice_marks', 'forgotten', 'fields', 'views', 'faces'] loop
    execute format('alter table %I enable row level security', t);
    execute format('drop policy if exists own on %I', t);
    execute format('create policy own on %I to laiby_app using (tenant_id = current_setting(''app.tenant'', true)) with check (tenant_id = current_setting(''app.tenant'', true))', t);
  end loop;
end $$;
alter table tenants enable row level security;
drop policy if exists own on tenants;
create policy own on tenants to laiby_app using (id = current_setting('app.tenant', true));
grant usage on schema public to laiby_app;
grant select on tenants, writings to laiby_app;
grant select, insert, update, delete on groups, joins, addresses, subscribers, memberships, inbound, campaigns, domains, fields, views to laiby_app;
grant select, insert, update on deliveries, files, file_requests, notice_marks, faces to laiby_app;
grant select, insert on consents, audit, outbox, media, support, forgotten to laiby_app;
