-- =============================================================================================
-- db/policies/rls.sql — EVERY enable, force, policy and grant, in one reviewable file.
--
-- Applied by scripts/migrate.ts AFTER the numbered migrations, on every run, idempotently.
-- Convention (architecture §8): a new tenant-scoped table is added to the classification below in
-- the SAME commit as its migration. apps/api/test/arch/rls.test.ts fails the build if it isn't.
--
-- THE THREE CLASSES
--
--   TENANT      tenant_id NOT NULL. RLS enabled + FORCED. One policy, for swenlly_app only.
--               swenlly_system holds NO GRANT AT ALL on these tables — the pre-tenant-resolution
--               code path is structurally incapable of a cross-tenant read, not merely policed
--               into one (architecture §5).
--
--   DUAL        tenant_id nullable/pre-resolution. RLS enabled + FORCED, with TWO policies:
--               tenant_isolation (swenlly_app) and system_access (swenlly_system). These are the
--               only tables swenlly_system can touch, and `system_access` is the machine-readable
--               marker the arch test uses to tell the two classes apart.
--
--   GLOBAL      no tenant_id at all (auth, nonces, counters, storage accounts). No RLS to apply;
--               isolation here is by GRANT and by the fact that they carry no tenant data. `users`
--               is the one exception (fix round 7A): it stays GLOBAL for the tenant_id-driven loop
--               below (it has no such column), but carries its OWN read-only, NOT FORCED policy
--               for swenlly_app — scoped by `tenant_members` membership rather than `tenant_id` —
--               so the dashboard can resolve a releasing operator's name without granting a
--               cross-tenant read of the whole table. See that policy's own comment.
--
-- swenlly_owner gets no policy anywhere. FORCE ROW LEVEL SECURITY applies to the owner too, so
-- the migration role cannot read tenant rows either. That is deliberate: it means the RLS soak
-- test cannot pass by accident, and a support script has to choose a tenant like everyone else.
-- =============================================================================================

-- Nothing is granted to PUBLIC, ever.
REVOKE ALL ON ALL TABLES    IN SCHEMA public FROM PUBLIC;
REVOKE ALL ON ALL SEQUENCES IN SCHEMA public FROM PUBLIC;
REVOKE ALL ON ALL FUNCTIONS IN SCHEMA public FROM PUBLIC;

-- app_current_tenant() is called from inside every policy, and a policy expression is evaluated
-- with the INVOKER's privileges — so without this grant every tenant query dies with
-- "permission denied for function app_current_tenant". The trigger functions are granted for the
-- same reason (a BEFORE trigger fires as the invoking role).
GRANT EXECUTE ON FUNCTION app_current_tenant()                  TO swenlly_app, swenlly_system;
-- RT4-05 (fix round 7B, migration 0200): the acting-user companion to app_current_tenant() —
-- `tenant_members`' owner-only WITH CHECK below is the one policy that reads it today.
GRANT EXECUTE ON FUNCTION app_current_user()                    TO swenlly_app, swenlly_system;
GRANT EXECUTE ON FUNCTION set_updated_at()                      TO swenlly_app, swenlly_system;
GRANT EXECUTE ON FUNCTION forbid_update_delete()                TO swenlly_app, swenlly_system;
GRANT EXECUTE ON FUNCTION tenants_guard_consent_mode()          TO swenlly_app, swenlly_system;
GRANT EXECUTE ON FUNCTION tenants_guard_outbound_pause()        TO swenlly_app, swenlly_system;
GRANT EXECUTE ON FUNCTION subscribers_guard_status()            TO swenlly_app, swenlly_system;
-- 0313 / 0310 (FT-2 Phase 1a): BEFORE-trigger functions fire as the invoking role.
GRANT EXECUTE ON FUNCTION subscribers_freeze_source()           TO swenlly_app, swenlly_system;
GRANT EXECUTE ON FUNCTION import_batches_freeze_attestation()   TO swenlly_app, swenlly_system;
GRANT EXECUTE ON FUNCTION broadcast_recipients_guard_insert()   TO swenlly_app, swenlly_system;
GRANT EXECUTE ON FUNCTION broadcast_recipients_guard_send()     TO swenlly_app, swenlly_system;

-- Retention (0009). The tenant-scoped purges run inside withTenant(), so RLS bounds each call to
-- one tenant; the system-scoped ones run on the system pool, which cannot reach a tenant table.
-- 0140 (One Clock, CLAUDE.md §3): every sweep below now takes a trailing `p_now timestamptz
-- DEFAULT now()`, exactly like `purge_expired_webhook_nonces` already did for RT-08 — the grant
-- covers the REAL signature; a bare zero/original-arity call still resolves via the default.
GRANT EXECUTE ON FUNCTION purge_expired_pending_subscribers(timestamptz)   TO swenlly_app;
GRANT EXECUTE ON FUNCTION purge_expired_consent_records(timestamptz)       TO swenlly_app;
-- 0312 (FT-2 Phase 1a): the HMAC tombstone sweep is tenant-scoped (contact_attempts is TENANT class).
GRANT EXECUTE ON FUNCTION purge_expired_contact_attempts(timestamptz)      TO swenlly_app;
-- 0312: the platform "לא ביקשתי" block list is GLOBAL with NO table grant to any runtime role; these
-- SECURITY DEFINER functions are its only door, and only the tenant-bound role may call them. The
-- key-id probe is also needed on the system pool at boot (lib/contactHmac.ts).
GRANT EXECUTE ON FUNCTION record_import_objection(bytea, text, timestamptz) TO swenlly_app;
GRANT EXECUTE ON FUNCTION is_import_blocked(bytea[])                        TO swenlly_app;
GRANT EXECUTE ON FUNCTION import_blocked_hmacs(bytea[])                     TO swenlly_app;
GRANT EXECUTE ON FUNCTION import_hmac_key_ids_in_use(timestamptz)           TO swenlly_app, swenlly_system;
-- 0040 (E4). Tenant-scoped for the same reason the consent purge is: it joins consent_records.
GRANT EXECUTE ON FUNCTION purge_expired_outbound_sends(interval, timestamptz) TO swenlly_app;
GRANT EXECUTE ON FUNCTION purge_expired_raw_inbound(timestamptz)           TO swenlly_system;
-- RT-08: the function now takes (p_now, p_retention_seconds), both defaulted — grant covers the
-- real signature; a bare `purge_expired_webhook_nonces()` call still resolves via the defaults.
GRANT EXECUTE ON FUNCTION purge_expired_webhook_nonces(timestamptz, integer) TO swenlly_system;
-- RT4-07 (fix round 7B, migration 0201): now takes a trailing p_now, same shape as every other
-- sweep above — grant covers the real signature; a bare one-arg call still resolves via the
-- default.
GRANT EXECUTE ON FUNCTION purge_old_rate_counters(interval, timestamptz) TO swenlly_system;
-- 0122/0140: jobs is DUAL-class (tenant_id nullable, swenlly_system sees every tenant's rows),
-- which is exactly what a cross-tenant sweep of the queue table needs. `p_now` (0140): see above.
GRANT EXECUTE ON FUNCTION purge_expired_jobs(interval, bigint, timestamptz)  TO swenlly_system;
-- 0403: the generated `address_key` columns call it as whoever writes the row. Pure text in, text out.
-- swenlly_system counts the invitations sent to one mailbox with it (domain/team/service.ts).
GRANT EXECUTE ON FUNCTION address_key(text) TO swenlly_app, swenlly_system;

DO $rls$
DECLARE
  -- ---- TENANT class: app-only, swenlly_system gets nothing -----------------------------------
  tenant_tables text[] := ARRAY[
    'subscribers', 'consent_records', 'suppressions',
    'files', 'file_request_tokens', 'requester_allowlist', 'file_requests',
    'public_links', 'file_copies', 'file_shares', 'copy_intents',
    'broadcasts', 'broadcast_recipients', 'delivery_events',
    -- 0031: the reply-to verification challenge. Tenant class, not dual: it is created by a
    -- signed-in owner inside withTenant(), never by the pre-resolution ingest path.
    'contact_verifications',
    -- 0150 (nice-to-have 4b): sendClarificationOnce's rowcount-guarded "once, ever" marker.
    -- Tenant class: written only from the dispatch stage, inside withTenant().
    'subscribe_clarification_sent',
    -- Drive connection tier (`docs/design/17-…md` §1.3/§5.1). Both created only inside a
    -- signed-in owner's session (withTenant()) — swenlly_system gets no grant on either.
    'oauth_authorizations',
    -- The token vault. This generic loop gives it a STANDARD tenant_isolation policy, which is
    -- deliberately a SECOND LOCK with NO grant behind it (§2.3) — see the explicit REVOKE and the
    -- swenlly_secrets-only `secret_access` policy added for this table below.
    'storage_account_secrets',
    -- 0300 (`docs/06-prd-subscription-billing.md` §5.3): the monthly-quota ledger. Written only by
    -- `scheduleSend`, inside the owner's withTenant() transaction — swenlly_system gets nothing.
    'billing_send_reservations',
    -- 0310-0314 (FT-2 Phase 1a, docs/design/20-ft2-architecture.md §2.6/§2.7/§3.1). All written
    -- only from the owner's session or a tenant-scoped job; swenlly_system gets nothing.
    'import_batches', 'import_rows', 'contact_attempts', 'groups', 'group_members',
    -- 0322-0324 (FT-2 Phase 2, docs/design/20-ft2-architecture.md §4): text-only templates and the
    -- test-send record. Owner-session writes only; swenlly_system gets nothing.
    'templates', 'test_sends',
    -- 0353: automatic sequences. Written from the owner's session and the tenant-scoped sweep; swenlly_system gets nothing.
    'automations',
    -- 0382: why somebody left (a code, no text) and when each person last opened the bell. Tenant-scoped writes only.
    'unsubscribe_reasons', 'notice_seen',
    -- 0386: the steps, exits and per-person runs of a flow. Same writers as `automations`; swenlly_system gets nothing.
    'automation_steps', 'automation_exits', 'automation_runs', 'automation_run_steps',
    -- 0441: who left a group whose leaving starts an automation. Written by a trigger only, as the role that made the change.
    'group_departures',
    -- 0443: whom a rule would move while a waiting mailing holds the list still. Same writers as `group_members`.
    'smart_group_waits',
    -- 0365: the picture library and the brand styles. Owner-session writes only; swenlly_system gets nothing.
    'pictures', 'brand_styles',
    -- 0405-0406: webhooks and the API's repeated-write record. Tenant session and tenant-scoped jobs only.
    'api_idempotency', 'webhook_endpoints', 'webhook_deliveries',
    -- 0408: when each person became active and stopped. Written by a trigger only, as the role that made the change.
    'subscriber_moves',
    -- 0409: whether the account's keys may invite.
    'api_invites',
    -- 0356: the owner's folders for mailings. Owner-session writes only; swenlly_system and swenlly_assistant get nothing.
    'campaign_folders',
    -- 0360: the owner's own fields and their values (recipient PII). Tenant session only; swenlly_system and swenlly_assistant get nothing.
    'subscriber_fields', 'subscriber_field_values',
    -- 0401: what a sign-up form said, and each request made through one (recipient PII). Tenant only; swenlly_system and swenlly_assistant get nothing.
    'signup_form_versions', 'signup_form_submissions',
    -- 0421: what each reader chose, the preference mails sent to them, and group changes waiting (recipient PII). Tenant only.
    'preference_changes', 'preference_mails', 'preference_group_waits',
    -- 0330 (FT-2 Phase 3, docs/design/20-ft2-architecture.md section 5): the owner's per-step skip choice.
    'setup_step_skips',
    -- 0344: the owner's last chosen setup mode (`last_mode`). Owner-session writes only; swenlly_assistant gets nothing.
    'setup_preferences',
    -- 0346 (FT-2 Phase 5, F7): first-session mode and mode at first completion. Owner-session writes only; swenlly_assistant gets nothing.
    'setup_milestones',
    -- 0341 (FT-2 Phase 4, docs/design/20-ft2-architecture.md §6.8): the assistant's conversation, turn and ledger
    -- tables. The owner's POST (swenlly_app) writes the owner message and the turn; the loop (swenlly_assistant,
    -- its own policies at the end of this file) writes everything after. swenlly_system gets nothing.
    'assistant_conversations', 'assistant_messages', 'assistant_turns', 'assistant_turn_events', 'assistant_usage'
  ];
  -- ---- DUAL class: app sees its tenant, system sees everything --------------------------------
  dual_tables text[] := ARRAY[
    'inbound_messages', 'inbound_quarantine', 'anomalies', 'audit_log', 'jobs', 'tenant_members',
    -- 0010: the outbound send log. DUAL for the same reason as inbound_messages — a Brevo
    -- delivery event arrives with an address and a provider message id and no tenant, and every
    -- table that could name the tenant (broadcast_recipients, subscribers, delivery_events) is
    -- TENANT class. Resolution has to happen somewhere the system role can read.
    'outbound_sends',
    -- 0300: billing. DUAL because the renewal scheduler enumerates due accounts from the worker
    -- tick with no tenant context (the `jobs` reasoning), and because the tenants AFTER INSERT
    -- trigger opens the trial account as the PROVISIONING role, which is swenlly_system.
    'billing_accounts', 'billing_charges',
    -- 0380: invitations. DUAL because the person who accepts one has no business yet: the code is looked up before any
    -- tenant is known, like a session cookie.
    'team_invites',
    -- 0405: API keys. DUAL because a request arrives with a key and no tenant: the key is what names the tenant.
    'api_keys',
    -- 0401: `/f/<token>` arrives with no tenant. The grant below lets swenlly_system read three columns of this table, no more.
    'signup_forms',
    -- 0410: the handoff meter. DUAL because the provider's daily limit is shared by every tenant and the platform's own mail.
    'outbound_handoffs', 'capacity_holds'
  ];
  t text;
BEGIN
  FOREACH t IN ARRAY tenant_tables || dual_tables LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('ALTER TABLE %I FORCE  ROW LEVEL SECURITY', t);

    EXECUTE format('DROP POLICY IF EXISTS tenant_isolation ON %I', t);
    EXECUTE format($f$
      CREATE POLICY tenant_isolation ON %I
        AS PERMISSIVE FOR ALL TO swenlly_app
        USING      (tenant_id = app_current_tenant())
        WITH CHECK (tenant_id = app_current_tenant())
    $f$, t);
  END LOOP;

  FOREACH t IN ARRAY dual_tables LOOP
    -- The marker policy. Its NAME is the contract the arch test reads: a table carrying
    -- `system_access` is declared dual-scope and may hold swenlly_system grants; every other
    -- tenant_id-bearing table must hold none.
    EXECUTE format('DROP POLICY IF EXISTS system_access ON %I', t);
    EXECUTE format($f$
      CREATE POLICY system_access ON %I
        AS PERMISSIVE FOR ALL TO swenlly_system
        USING (true) WITH CHECK (true)
    $f$, t);
  END LOOP;

  -- Defensive, not decorative: assert the critical property rather than relying on never having
  -- typed a GRANT. If someone granted swenlly_system access to a tenant table, this takes it back.
  FOREACH t IN ARRAY tenant_tables LOOP
    EXECUTE format('REVOKE ALL ON TABLE %I FROM swenlly_system', t);
  END LOOP;
END
$rls$;

-- ---------------------------------------------------------------------------------------------
-- storage_account_secrets — the token vault's SECOND lock (architecture §2.3/§5.1). The generic
-- loop above already gave it a `tenant_isolation` policy bound to `swenlly_app`; that role holds
-- NO GRANT on this table (explicit REVOKE below, because this file is applied idempotently on
-- EVERY run — an earlier database state's wider grant would otherwise survive forever, same
-- reasoning as `tenant_members`'s own explicit REVOKE INSERT above). Only `swenlly_secrets` may
-- read or write it, through its OWN permissive policy (mirroring `system_access`'s
-- USING(true)/WITH CHECK(true) DUAL shape) — a role with no grant on the tenant path or the
-- pre-auth ingest path cannot dump the vault even if a future bug reached for it.
-- ---------------------------------------------------------------------------------------------
REVOKE ALL ON TABLE storage_account_secrets FROM swenlly_app;
REVOKE ALL ON TABLE storage_account_secrets FROM swenlly_system;
DROP POLICY IF EXISTS secret_access ON storage_account_secrets;
CREATE POLICY secret_access ON storage_account_secrets
  AS PERMISSIVE FOR ALL TO swenlly_secrets
  USING (true) WITH CHECK (true);

-- ---------------------------------------------------------------------------------------------
-- storage_accounts — DUAL, but with NON-STANDARD policies (architecture §5.1), so it is handled
-- entirely here rather than through the generic dual_tables loop above:
--   * tenant_isolation's USING carries a `tenant_id IS NULL` arm — every tenant may still read the
--     shared platform accounts — but its WITH CHECK does NOT, so a tenant can create only its own
--     customer_drive row and can never mint (or repoint onto itself) a platform-wide account.
--   * system_access is scoped to `tenant_id IS NULL`, not USING(true): the pre-authentication
--     ingest path and the provisioning CLI keep exactly the access they have today (platform rows)
--     and gain NO visibility into which customer connected which Google address — `account_email`
--     is personal data and the flood-exposed path has no business reading it.
--   * secrets_access lets swenlly_secrets read the identity columns (GRANT below is column-
--     limited) across every tenant — the vault role has no live tenant session to scope by, and
--     the credential-rotation job and the revoke job both need to resolve an account by bare id.
-- ---------------------------------------------------------------------------------------------
ALTER TABLE storage_accounts ENABLE ROW LEVEL SECURITY;
ALTER TABLE storage_accounts FORCE  ROW LEVEL SECURITY;

DROP POLICY IF EXISTS tenant_isolation ON storage_accounts;
CREATE POLICY tenant_isolation ON storage_accounts
  AS PERMISSIVE FOR ALL TO swenlly_app
  USING      (tenant_id IS NULL OR tenant_id = app_current_tenant())
  WITH CHECK (tenant_id = app_current_tenant());

DROP POLICY IF EXISTS system_access ON storage_accounts;
CREATE POLICY system_access ON storage_accounts
  AS PERMISSIVE FOR ALL TO swenlly_system
  USING (tenant_id IS NULL) WITH CHECK (tenant_id IS NULL);

DROP POLICY IF EXISTS secrets_access ON storage_accounts;
CREATE POLICY secrets_access ON storage_accounts
  AS PERMISSIVE FOR SELECT TO swenlly_secrets
  USING (true);

-- ---------------------------------------------------------------------------------------------
-- tenants — special case: the scoping column is `id`, not `tenant_id`.
-- ---------------------------------------------------------------------------------------------
ALTER TABLE tenants ENABLE ROW LEVEL SECURITY;
ALTER TABLE tenants FORCE  ROW LEVEL SECURITY;
DROP POLICY IF EXISTS tenant_self ON tenants;
CREATE POLICY tenant_self ON tenants
  AS PERMISSIVE FOR ALL TO swenlly_app
  USING      (id = app_current_tenant())
  WITH CHECK (id = app_current_tenant());
DROP POLICY IF EXISTS system_access ON tenants;
CREATE POLICY system_access ON tenants
  AS PERMISSIVE FOR ALL TO swenlly_system
  USING (true) WITH CHECK (true);

-- ---------------------------------------------------------------------------------------------
-- users — special case, added for the release-UI gap list item 2 (fix round 7A): a `released_by`/
-- `released_by_user_id` handed to the dashboard as a bare uuid is not a name a client can render,
-- but `users` carries no `tenant_id` (§7.1 — the tenant link is `tenant_members`), so it never
-- entered the tenant_id-driven loop above and `swenlly_app` held NO GRANT on it at all — every
-- dashboard join that would resolve a releasing operator's name was, until this, a hard "permission
-- denied", which is exactly why `ConsentProof`/`QuarantineRow`/`ApprovalRow` carried only the bare
-- id. Letting swenlly_app read `users` UNCONDITIONALLY would resolve ANY account platform-wide —
-- including one that belongs to a tenant the caller has never heard of — so this is scoped by
-- CURRENT TENANT MEMBERSHIP instead of by `tenant_id` (there is none): a row is visible only when
-- its `id` is a member of `app_current_tenant()`, via `tenant_members` (itself DUAL-scope,
-- RLS'd, and already granted to swenlly_app above) — the same AC-D2 "a foreign tenant's row is
-- simply not found" property every other join in this file relies on, applied to an id that could
-- otherwise reach across the whole users table.
--
-- RT4-05 (fix round 7B): NOW FORCEd. Round 7A's stated reason for leaving it un-FORCEd was
-- `scripts/perf-seed.ts` inserting as the table owner for local seeding — checked against the
-- actual script rather than taken on the comment's word (CLAUDE.md §3): `seedTenantShell`'s
-- `users` INSERT runs on `withSystemTx` (`swenlly_system`, `perf-lib.ts`), which already holds
-- its OWN `system_access` policy above and is therefore untouched by FORCE — FORCE only removes
-- the TABLE OWNER's (`swenlly_owner`) automatic bypass, and nothing in this codebase writes
-- `users` as `swenlly_owner`. The restore drill (`scripts/restore-drill.sh`) already documents
-- and tests this exact FORCE-blocks-the-owner shape for every other table in this file — `users`
-- was the one exception with no defence left once `tenant_member_read` below is the only thing
-- standing between a tenant-scoped reader and a foreign account, and closing it costs nothing a
-- real caller relies on.
-- ---------------------------------------------------------------------------------------------
ALTER TABLE users ENABLE ROW LEVEL SECURITY;
ALTER TABLE users FORCE  ROW LEVEL SECURITY;
DROP POLICY IF EXISTS system_access ON users;
CREATE POLICY system_access ON users
  AS PERMISSIVE FOR ALL TO swenlly_system
  USING (true) WITH CHECK (true);
DROP POLICY IF EXISTS tenant_member_read ON users;
CREATE POLICY tenant_member_read ON users
  AS PERMISSIVE FOR SELECT TO swenlly_app
  USING (id IN (SELECT user_id FROM tenant_members WHERE tenant_id = app_current_tenant()));

-- ---------------------------------------------------------------------------------------------
-- tenant_members — RT4-05's OTHER half: the policy above is only as good as the membership row
-- it trusts. The generic DUAL-class loop above already gave `tenant_members` a `tenant_isolation`
-- policy whose `WITH CHECK (tenant_id = app_current_tenant())` constrains the TENANT column and
-- says NOTHING about `user_id` — a tenant-scoped `swenlly_app` connection could insert
-- `(my_tenant, <any uuid on the platform>, 'member')` and immediately read that account through
-- `tenant_member_read` above. OVERRIDDEN here with a stricter version, same pattern as `users`'
-- own special case: the generic loop's policy is dropped and replaced, not skipped, so a future
-- reviewer diffing `tenant_tables`/`dual_tables` still sees every table pass through it once.
--
-- WITH CHECK now ALSO requires the acting user (`app_current_user()`, migration 0200) to already
-- be an OWNER of the target tenant — the row it is allowed to invent must itself point at a real
-- membership the actor holds, closing the self-authorizing loop RT4-05 found. The self-referential
-- EXISTS subquery is the standard RLS idiom for "a row in this same table proves the actor may
-- write": the subquery is a SELECT and is bounded by THIS SAME policy's own USING clause
-- (`tenant_id = app_current_tenant()`), not by WITH CHECK, so there is no recursion — only ever
-- one extra indexed lookup.
--
-- USING (read/update/delete) is left at plain tenant scoping, unchanged from the generic loop —
-- RT4-05 is specifically about INSERT (minting a new, self-serving membership row), and DELETE
-- stays grabbable by the tenant's own owner-gated dashboard flows this fix round does not touch.
--
-- swenlly_app's INSERT grant is REVOKED below (RT4-05's other stated remedy): no HTTP route
-- inserts `tenant_members` today, and the round's decision record is explicit that it stays that
-- way "until an invite route exists" — so this WITH CHECK is defence-in-depth for a grant that,
-- as of this migration, nothing can even reach. `createOwnerUser` (the one existing writer, at
-- provisioning) is re-routed to `swenlly_system` (which already holds SELECT here, DUAL-class,
-- and gains INSERT below) rather than `swenlly_app`, because provisioning the FIRST owner of a
-- brand-new tenant has no pre-existing owner to satisfy this WITH CHECK against — see
-- `domain/auth/login.ts#createOwnerUser`'s own updated comment.
-- ---------------------------------------------------------------------------------------------
DROP POLICY IF EXISTS tenant_isolation ON tenant_members;
CREATE POLICY tenant_isolation ON tenant_members
  AS PERMISSIVE FOR ALL TO swenlly_app
  USING (tenant_id = app_current_tenant())
  WITH CHECK (
    tenant_id = app_current_tenant()
    AND EXISTS (
      SELECT 1 FROM tenant_members m
       WHERE m.tenant_id = app_current_tenant()
         AND m.user_id = app_current_user()
         AND m.role = 'owner'
    )
  );

-- =============================================================================================
-- GRANTS — written out per table so a reviewer can read the blast radius of each role.
-- =============================================================================================

-- ---- swenlly_app: the tenant-bound role. Every statement runs inside withTenant(). ------------
GRANT SELECT, UPDATE                         ON tenants              TO swenlly_app;
GRANT SELECT, INSERT                         ON storage_accounts     TO swenlly_app;
-- Drive connection tier, architecture §5.1: swenlly_app may connect its OWN tenant's Drive (a
-- full INSERT of a new customer_drive row, WITH CHECK-bound to app_current_tenant() above) and
-- may update ONLY the connection-lifecycle columns of an EXISTING row — never `kind`, `provider`,
-- `credential_ref` or `tenant_id`, so a tenant can manage its own connection but can never
-- re-point a row at a different provider identity or a different tenant (security review #10).
-- R18-4 / H2 (`docs/review/38-red-team-drive-pass4.md`): narrowed to the columns the repository
-- (`db/repositories/storageAccounts.ts`) actually writes. `connected_at`, `connected_by`,
-- `account_email`, `external_account_id`, `granted_scopes` and `root_folder_id` are set once, at
-- INSERT; nothing UPDATEs them, so a tenant-bound role has no business being able to (the
-- cross-tenant "one tenant per Google account" index keys on `external_account_id`). The REVOKE
-- makes the narrowing real on a database that already carries the wider grant.
REVOKE UPDATE ON storage_accounts FROM swenlly_app;
GRANT UPDATE (
  status, disconnected_at, last_verified_at, last_error_code, last_error_at, last_error_detail
) ON storage_accounts TO swenlly_app;
-- DELETE is for the purge sweep alone (purge_expired_oauth_authorizations, SECURITY INVOKER,
-- runs as swenlly_app inside withTenant()) — no route ever deletes a row itself.
GRANT SELECT, INSERT, UPDATE, DELETE         ON oauth_authorizations TO swenlly_app;
-- RT4-05 (fix round 7B): INSERT revoked — no HTTP route inserts this table today, and the round's
-- decision record keeps it that way "until an invite route exists" (see the WITH CHECK override
-- above for the full reasoning). DELETE is kept: it is not the RT4-05 finding, and the tenant's
-- own owner-gated dashboard flows this fix round does not touch may still rely on it. The explicit
-- REVOKE (not just a narrower GRANT line below) matters because this file is applied idempotently
-- on EVERY run (this file's own header) — a GRANT never un-grants a PRIOR run's wider privilege,
-- so a database migrated forward from before this fix would otherwise keep INSERT forever.
-- 0380: DELETE revoked too. Members are added, changed and removed by `domain/team/service.ts` on the system pool, keyed by the
-- session's tenant and under a lock on the business row (last-owner protection), like billing. No tenant-bound query bug can
-- remove an owner.
REVOKE INSERT, UPDATE, DELETE                ON tenant_members  FROM swenlly_app;
GRANT SELECT                                 ON tenant_members       TO swenlly_app;
-- Everything an owner may see about an invitation. Never `code_hash`.
REVOKE ALL                                   ON team_invites    FROM swenlly_app;
GRANT SELECT (id, tenant_id, email, role, areas, invited_by, created_at, last_sent_at, send_count, expires_at, accepted_at, cancelled_at)
                                             ON team_invites         TO swenlly_app;
GRANT SELECT, INSERT, UPDATE                 ON unsubscribe_reasons  TO swenlly_app;
GRANT SELECT, INSERT, UPDATE                 ON notice_seen          TO swenlly_app;
GRANT SELECT, INSERT, UPDATE, DELETE         ON subscribers          TO swenlly_app;
GRANT SELECT, INSERT, UPDATE, DELETE         ON consent_records      TO swenlly_app;
GRANT SELECT, INSERT, UPDATE, DELETE         ON suppressions         TO swenlly_app;
-- FT-2 Phase 1a. DELETE on the batch and its rows is for the retention sweep (staged 72 h, held 30
-- days) and an owner's own cancel; the tombstone is insert-and-expire only; the block list has NO
-- grant here by design (see the function grants above).
GRANT SELECT, INSERT, UPDATE, DELETE         ON import_batches       TO swenlly_app;
GRANT SELECT, INSERT, UPDATE, DELETE         ON import_rows          TO swenlly_app;
GRANT SELECT, INSERT, DELETE                 ON contact_attempts     TO swenlly_app;
GRANT SELECT, INSERT, UPDATE, DELETE         ON groups               TO swenlly_app;
GRANT SELECT, INSERT, DELETE                 ON group_members        TO swenlly_app;
GRANT SELECT, INSERT, UPDATE, DELETE         ON subscriber_fields       TO swenlly_app;
GRANT SELECT, INSERT, UPDATE, DELETE         ON subscriber_field_values TO swenlly_app;
-- 0401: a version is evidence (no UPDATE, no DELETE); a form is hidden, never deleted.
GRANT SELECT, INSERT, UPDATE                 ON signup_forms            TO swenlly_app;
GRANT SELECT, INSERT                         ON signup_form_versions    TO swenlly_app;
GRANT SELECT, INSERT, UPDATE                 ON signup_form_submissions TO swenlly_app;
-- 0421: an answer is evidence (no UPDATE, no DELETE; it goes with the person).
GRANT SELECT, INSERT                         ON preference_changes      TO swenlly_app;
GRANT SELECT, INSERT                         ON preference_mails        TO swenlly_app;
GRANT SELECT, INSERT, UPDATE, DELETE         ON preference_group_waits  TO swenlly_app;
REVOKE ALL                                   ON signup_forms            FROM swenlly_system;
GRANT SELECT (id, tenant_id, token)          ON signup_forms            TO swenlly_system;
-- FT-2 Phase 2. A test send is never deleted by the app (its rows are the rate-limit ledger).
GRANT SELECT, INSERT, UPDATE, DELETE         ON templates            TO swenlly_app;
GRANT SELECT, INSERT, UPDATE                 ON test_sends           TO swenlly_app;
GRANT SELECT, INSERT, UPDATE, DELETE         ON automations          TO swenlly_app;
GRANT SELECT, INSERT, UPDATE, DELETE         ON automation_steps     TO swenlly_app;
GRANT SELECT, INSERT, DELETE                 ON automation_exits     TO swenlly_app;
GRANT SELECT, INSERT, UPDATE                 ON automation_runs      TO swenlly_app;
GRANT SELECT, INSERT, UPDATE                 ON automation_run_steps TO swenlly_app;
-- 0365: no UPDATE on the columns that say what a picture IS (bytes, size, digest): an approved message must keep its picture.
REVOKE UPDATE ON pictures FROM swenlly_app;
GRANT SELECT, INSERT, DELETE                 ON pictures             TO swenlly_app;
GRANT UPDATE (name, alt_text, updated_at, deleted_at) ON pictures    TO swenlly_app;
GRANT SELECT, INSERT, UPDATE, DELETE         ON brand_styles         TO swenlly_app;
GRANT SELECT, INSERT, UPDATE, DELETE         ON campaign_folders     TO swenlly_app;
-- 0405: what a key may do is fixed when it is made. The app can only revoke it; the pre-tenant role can only find it and note its use.
REVOKE ALL ON api_keys FROM swenlly_app, swenlly_system;
GRANT SELECT, INSERT                         ON api_keys             TO swenlly_app;
GRANT UPDATE (revoked_at, revoked_by_user_id) ON api_keys            TO swenlly_app;
GRANT SELECT                                 ON api_keys             TO swenlly_system;
GRANT UPDATE (last_used_at)                  ON api_keys             TO swenlly_system;
GRANT SELECT, INSERT, UPDATE, DELETE         ON api_idempotency      TO swenlly_app;
GRANT SELECT, INSERT, UPDATE, DELETE         ON webhook_endpoints    TO swenlly_app;
GRANT SELECT, INSERT, UPDATE, DELETE         ON webhook_deliveries   TO swenlly_app;
-- 0408: a record. The app adds to it (through the trigger) and reads it; nothing changes a line.
GRANT SELECT, INSERT                         ON subscriber_moves     TO swenlly_app;
GRANT SELECT, INSERT, UPDATE                 ON api_invites          TO swenlly_app;
-- The triggers of 0406 call it as the role that made the change. Without this every confirmation and unsubscribe would fail.
GRANT EXECUTE ON FUNCTION record_webhook_event(uuid, text, uuid, timestamptz) TO swenlly_app;
-- 0441: the trigger inserts a departure, or moves its date on. The retention sweep deletes it.
GRANT SELECT, INSERT, UPDATE, DELETE         ON group_departures     TO swenlly_app;
GRANT SELECT, INSERT, DELETE                 ON smart_group_waits    TO swenlly_app;
-- FT-2 Phase 3. A skip is inserted by the owner and deleted by an un-skip; it is never updated.
GRANT SELECT, INSERT, DELETE                 ON setup_step_skips     TO swenlly_app;
GRANT SELECT, INSERT, UPDATE                 ON setup_preferences    TO swenlly_app;
GRANT SELECT, INSERT, UPDATE                 ON setup_milestones     TO swenlly_app;
-- FT-2 Phase 4. The owner's POST /api/assistant/messages (one short withTenant transaction) inserts the conversation, the
-- owner message and the turn, and the watchdog/cancel/read routes update the turn. History is insert-only (a trigger
-- refuses UPDATE on messages for every role); DELETE is the retention sweep and "delete conversation".
GRANT SELECT, INSERT, UPDATE, DELETE         ON assistant_conversations TO swenlly_app;
GRANT SELECT, INSERT, DELETE                 ON assistant_messages     TO swenlly_app;
GRANT SELECT, INSERT, UPDATE, DELETE         ON assistant_turns        TO swenlly_app;
GRANT SELECT, INSERT, DELETE                 ON assistant_turn_events  TO swenlly_app;
GRANT SELECT                                 ON assistant_usage        TO swenlly_app;
GRANT SELECT                                 ON platform_flags         TO swenlly_app;
GRANT SELECT                                 ON assistant_platform_spend TO swenlly_app;
-- The operator script flips the runtime kill switch on the system pool (no redeploy).
GRANT SELECT, UPDATE                         ON platform_flags         TO swenlly_system;
GRANT SELECT, INSERT, UPDATE, DELETE         ON files                TO swenlly_app;
GRANT SELECT, INSERT, UPDATE, DELETE         ON file_request_tokens  TO swenlly_app;
GRANT SELECT, INSERT, UPDATE, DELETE         ON requester_allowlist  TO swenlly_app;
GRANT SELECT, INSERT, UPDATE                 ON file_requests        TO swenlly_app;
GRANT SELECT, INSERT, UPDATE                 ON public_links         TO swenlly_app;
GRANT SELECT, INSERT, UPDATE                 ON file_copies          TO swenlly_app;
GRANT SELECT, INSERT, UPDATE, DELETE         ON file_shares          TO swenlly_app;
GRANT SELECT, INSERT, UPDATE                 ON copy_intents         TO swenlly_app;
GRANT SELECT, INSERT, UPDATE, DELETE         ON broadcasts           TO swenlly_app;
GRANT SELECT, INSERT, UPDATE, DELETE         ON broadcast_recipients TO swenlly_app;
GRANT SELECT, INSERT                         ON delivery_events      TO swenlly_app;
GRANT SELECT, INSERT, UPDATE, DELETE         ON contact_verifications TO swenlly_app;
-- 0150 (nice-to-have 4b): the rowcount-guarded "once, ever" marker, written from the dispatch
-- stage inside withTenant() — no UPDATE/DELETE needed, it is never revised once inserted.
GRANT SELECT, INSERT                         ON subscribe_clarification_sent TO swenlly_app;
GRANT SELECT                                 ON inbound_messages     TO swenlly_app;
-- 0110 (S-3): UPDATE lets the dashboard's quarantine-release/-dismiss actions mark a disposition
-- on the tenant's own row (`released_at`/`dismissed_at` + actor) inside withTenant() — the
-- tenant_isolation policy above is what still keeps that scoped to the caller's own tenant.
GRANT SELECT, UPDATE                         ON inbound_quarantine   TO swenlly_app;
GRANT SELECT, UPDATE                         ON anomalies            TO swenlly_app;
GRANT SELECT, INSERT, UPDATE                 ON jobs                 TO swenlly_app;
-- audit_log is append-only for everyone: no UPDATE, no DELETE, by GRANT and by trigger (AC-F7).
GRANT SELECT, INSERT                         ON audit_log            TO swenlly_app;
-- The send log is evidence too. UPDATE is refused by GRANT and by trigger (0010), so a recorded
-- send can never be ALTERED. DELETE is granted for exactly one caller — the E4 retention sweep,
-- which runs as swenlly_app inside withTenant() because it has to join `consent_records`, a
-- TENANT-class table (0040) — and 0040's `outbound_sends_no_delete` trigger refuses every delete
-- that has not declared itself that sweep. swenlly_system gets no DELETE at all.
GRANT SELECT, INSERT, DELETE                 ON outbound_sends       TO swenlly_app;
-- 0300 billing. swenlly_app (every dashboard request) may READ its own account and charges and
-- may write a quota reservation — nothing else. Entitlements (state, plan, period, trial approval,
-- payment refs) and the charge ledger are written ONLY by swenlly_system (`domain/billing/
-- renewal.ts` runs on the system pool, keyed by a tenant id taken from the session or the job),
-- so an injection or query bug in any tenant-scoped route cannot make an account paid, approved
-- or un-suspended (AppSec H1 on the billing review). The REVOKE is defensive, like the tenant-
-- class REVOKE above: it takes back a broader grant if one is ever typed.
REVOKE INSERT, UPDATE, DELETE                ON billing_accounts     FROM swenlly_app;
REVOKE INSERT, UPDATE, DELETE                ON billing_charges      FROM swenlly_app;
GRANT SELECT                                 ON billing_plans        TO swenlly_app;
-- 0413: GLOBAL plan data, no tenant in it. Changed by migration or by the database owner only.
GRANT SELECT                                 ON plan_daily_limits    TO swenlly_app;
GRANT SELECT                                 ON billing_accounts     TO swenlly_app;
GRANT SELECT, INSERT                         ON billing_send_reservations TO swenlly_app;
-- 0327: re-scheduling a job-paused broadcast re-sizes ITS reservation (and only these two columns).
GRANT UPDATE (period_start, reserved)        ON billing_send_reservations TO swenlly_app;
GRANT SELECT                                 ON billing_charges      TO swenlly_app;

-- Dashboard read paths (AC-D1). security_invoker = true, so RLS still applies underneath.
GRANT SELECT ON v_subscriber_counts, v_broadcast_stats, v_file_recipients, v_consent_proof, v_setup_state
  TO swenlly_app;
-- users — COLUMN-level, and read-only: never the hash, the lockout counters or the session-
-- adjacent timestamps, which are not this feature's business (`tenant_member_read` above is what
-- scopes WHICH rows; this is what limits WHICH columns of the rows it does allow).
GRANT SELECT (id, display_name, email) ON users TO swenlly_app;
-- 0325 (P2-4a): the send job re-checks that the tenant's owner is still active. One column, still behind
-- the tenant_member_read policy (current tenant's members only); no broader grant.
GRANT SELECT (status) ON users TO swenlly_app;

-- ---- swenlly_system: pre-tenant-resolution ingest, the queue, and dashboard auth. -------------
-- The list below IS the blast radius of a bug in the pre-resolution path. Note what is absent:
-- subscribers, consent_records, suppressions, files, file_*, broadcasts, delivery_events.
-- Tenant and storage-account provisioning are PLATFORM operations, not tenant ones: swenlly_app
-- can never create a tenant (its WITH CHECK would have to already know the new id) and
-- swenlly_owner has no policy on any table, by design. So the platform role owns provisioning.
-- ADV4's "surviving a suspension is insert a row and re-provision" is exactly this grant.
GRANT SELECT, INSERT, UPDATE                 ON tenants              TO swenlly_system;
GRANT SELECT, INSERT, UPDATE                 ON storage_accounts     TO swenlly_system;
-- RT4-05 (fix round 7B): INSERT added — `createOwnerUser` (`domain/auth/login.ts`) now writes the
-- FIRST membership row through this role instead of swenlly_app's (now-revoked, see above)
-- INSERT: provisioning a brand-new tenant's first owner has no pre-existing owner to satisfy
-- `tenant_isolation`'s owner-only WITH CHECK against, and swenlly_system's own `system_access`
-- policy (USING/WITH CHECK true, DUAL-class) has no such requirement — it is the platform role,
-- exactly like tenant creation itself two lines above.
GRANT SELECT, INSERT, DELETE                 ON tenant_members       TO swenlly_system;
GRANT UPDATE (role, areas)                   ON tenant_members       TO swenlly_system;   -- 0380, 0471, domain/team/service.ts
GRANT SELECT, INSERT, UPDATE                 ON team_invites         TO swenlly_system;
GRANT SELECT, INSERT, UPDATE, DELETE         ON inbound_messages     TO swenlly_system;
GRANT SELECT, INSERT, UPDATE, DELETE         ON inbound_quarantine   TO swenlly_system;
GRANT SELECT, INSERT, UPDATE, DELETE         ON webhook_nonces       TO swenlly_system;
GRANT SELECT, INSERT, UPDATE, DELETE         ON rate_counters        TO swenlly_system;
GRANT SELECT, INSERT, UPDATE, DELETE         ON anomalies            TO swenlly_system;
GRANT SELECT, INSERT, UPDATE, DELETE         ON jobs                 TO swenlly_system;
GRANT SELECT, INSERT                         ON audit_log            TO swenlly_system;
-- Read: resolve a delivery event to its tenant. Insert: system/transactional mail is sent by
-- the send_mail handler, which runs pre-tenant on the system pool (0010).
GRANT SELECT, INSERT                         ON outbound_sends       TO swenlly_system;
GRANT SELECT                                 ON outbound_handoffs    TO swenlly_app;
GRANT SELECT, INSERT, DELETE                 ON outbound_handoffs    TO swenlly_system;
GRANT SELECT                                 ON capacity_holds       TO swenlly_app;
GRANT SELECT, INSERT, UPDATE, DELETE         ON capacity_holds       TO swenlly_system;
-- Auth is pre-tenant by construction: a session cookie is resolved to a user before any tenant
-- is known. These tables carry no tenant data (§7.1) — the tenant link is tenant_members.
GRANT SELECT, INSERT, UPDATE, DELETE         ON users                TO swenlly_system;
GRANT SELECT, INSERT, UPDATE, DELETE         ON sessions             TO swenlly_system;
GRANT SELECT, INSERT, UPDATE, DELETE         ON password_reset_codes TO swenlly_system;
-- 0300 billing: the ONLY writer of entitlements and money (see the swenlly_app block above). The
-- account row the tenants trigger opens (INSERT) and every lifecycle step advances (UPDATE); the
-- charge ledger (INSERT, and the one-way pending → settled UPDATE its trigger allows). No DELETE.
GRANT SELECT                                 ON billing_plans        TO swenlly_system;
GRANT SELECT                                 ON plan_daily_limits    TO swenlly_system;
GRANT SELECT, INSERT, UPDATE                 ON billing_accounts     TO swenlly_system;
GRANT SELECT, INSERT, UPDATE                 ON billing_charges      TO swenlly_system;
GRANT EXECUTE ON FUNCTION billing_accounts_open_trial()             TO swenlly_system;
GRANT EXECUTE ON FUNCTION billing_charges_settle_once()             TO swenlly_system;

-- ---- swenlly_secrets: the token vault, and NOTHING else (architecture §2.3). -------------------
-- Full access to the vault table itself, plus a column-limited, cross-tenant read of
-- storage_accounts' IDENTITY columns only — never `credential_ref` (meaningless without the
-- vault row anyway), and this role never sees a customer's granted_scopes or last_error text.
-- The revoke job and the credential resolver are this role's only two callers, and both already
-- know the (tenant_id, storage_account_id) pair before they ever open `withSecrets` — this grant
-- exists for the cases where only a bare account id is in hand (a job payload).
GRANT SELECT, INSERT, UPDATE, DELETE         ON storage_account_secrets TO swenlly_secrets;
GRANT SELECT (id, tenant_id, provider, kind, status, root_folder_id, external_account_id)
                                              ON storage_accounts     TO swenlly_secrets;

-- Drive connection tier: the oauth_authorizations purge sweep is TENANT-scoped (same reasoning as
-- purge_expired_pending_subscribers above) — it runs inside withTenant(), once per active tenant.
GRANT EXECUTE ON FUNCTION purge_expired_oauth_authorizations(timestamptz) TO swenlly_app;
-- 0343: the assistant conversation retention sweep is TENANT-scoped (withTenant(), swenlly_app). swenlly_assistant has no DELETE.
GRANT EXECUTE ON FUNCTION purge_expired_assistant_conversations(interval, timestamptz) TO swenlly_app;

-- =============================================================================================
-- swenlly_assistant — FT-2 Phase 4 (docs/design/20-ft2-architecture.md §6.4). INV-AI-1 and INV-AI-2 live HERE.
--
-- A dedicated login role, reachable only through `withAssistant()` (db/pool.ts), with an ALLOW-LIST of columns. It has no
-- grant on any address column and none on any owner-commit write, so "the assistant prepares; only the owner commits" and
-- "no recipient data reaches the LLM" do not depend on a prompt or on a WHERE clause. Every grant below is traceable to a
-- row of the per-tool table in doc 20 §6.5.1; `db/roles/swenlly_assistant.privileges.snapshot` pins the whole listing and
-- `test/arch/assistant-privileges.snapshot.test.ts` fails on any difference.
--
-- The REVOKE first makes this block the WHOLE truth on every run (this file is applied idempotently): a grant typed
-- elsewhere, or left by an earlier version of this block, does not survive.
-- =============================================================================================
REVOKE ALL ON ALL TABLES    IN SCHEMA public FROM swenlly_assistant;
REVOKE ALL ON ALL SEQUENCES IN SCHEMA public FROM swenlly_assistant;
REVOKE ALL ON ALL FUNCTIONS IN SCHEMA public FROM swenlly_assistant;

-- A policy expression runs with the invoker's privileges, so the role must be able to call the tenant GUC reader.
GRANT EXECUTE ON FUNCTION app_current_tenant() TO swenlly_assistant;

-- tenants: context, controls, the footer for the in-memory lint. NO owner_email, no billing or lane columns.
GRANT SELECT (id, slug, display_name, consent_mode, settings, status, assistant_disabled_at, assistant_owner_off_at)
  ON tenants TO swenlly_assistant;
DROP POLICY IF EXISTS assistant_select ON tenants;
CREATE POLICY assistant_select ON tenants AS PERMISSIVE FOR SELECT TO swenlly_assistant
  USING (id = app_current_tenant());

-- subscribers: counts only (`get_list_summary`, `v_assistant_setup_facts`). NO id, email, display_name, token.
GRANT SELECT (tenant_id, status, is_test) ON subscribers TO swenlly_assistant;
DROP POLICY IF EXISTS assistant_select ON subscribers;
CREATE POLICY assistant_select ON subscribers AS PERMISSIVE FOR SELECT TO swenlly_assistant
  USING (tenant_id = app_current_tenant());

-- import_batches: status and counts. No mapping, consent_note, attestation_text. `confirmed` and `rows_purged_at` are two
-- counters/timestamps `v_assistant_setup_facts` reads (doc 20 §6.4 listed neither: filed as a design gap).
GRANT SELECT (id, tenant_id, source, status, error_code, row_count, counts, confirmed, owner_ready_at, staged_expires_at,
              ready_expires_at, rows_purged_at, created_at)
  ON import_batches TO swenlly_assistant;
DROP POLICY IF EXISTS assistant_select ON import_batches;
CREATE POLICY assistant_select ON import_batches AS PERMISSIVE FOR SELECT TO swenlly_assistant
  USING (tenant_id = app_current_tenant());

-- broadcasts: read the draft text and its lint; INSERT a draft; UPDATE subject and body_text of an unlocked, plain-text draft.
-- No body_html (only the generated has_body_html), no status, scheduled_at, audience_*, lint_warnings_acknowledged, failure_reason.
GRANT SELECT (id, tenant_id, status, is_self_test, subject, body_text, has_body_html, content_version, send_locked_at,
              lint_status, lint_findings, started_at, completed_at, recipient_count, created_at, design, automation_id, unfinished_count)
  ON broadcasts TO swenlly_assistant;
-- 0351: `design` is block DATA the assistant may propose, like the text it already writes. It is parsed and rendered by
-- the same code as an owner's, and the owner still reviews and sends it. No subject_b and no automation column.
GRANT INSERT (tenant_id, subject, body_text, design, from_template_id) ON broadcasts TO swenlly_assistant;
GRANT UPDATE (subject, body_text, design) ON broadcasts TO swenlly_assistant;
DROP POLICY IF EXISTS assistant_select ON broadcasts;
CREATE POLICY assistant_select ON broadcasts AS PERMISSIVE FOR SELECT TO swenlly_assistant
  USING (tenant_id = app_current_tenant());
DROP POLICY IF EXISTS assistant_insert ON broadcasts;
CREATE POLICY assistant_insert ON broadcasts AS PERMISSIVE FOR INSERT TO swenlly_assistant
  WITH CHECK (tenant_id = app_current_tenant() AND status = 'draft' AND NOT is_self_test);
DROP POLICY IF EXISTS assistant_update ON broadcasts;
CREATE POLICY assistant_update ON broadcasts AS PERMISSIVE FOR UPDATE TO swenlly_assistant
  USING (tenant_id = app_current_tenant() AND status = 'draft' AND send_locked_at IS NULL AND NOT is_self_test AND NOT has_body_html
         AND automation_id IS NULL)
  WITH CHECK (tenant_id = app_current_tenant() AND status = 'draft');

-- broadcast_recipients: counts through v_broadcast_stats. NO email, subscriber_id, skip_reason.
GRANT SELECT (id, tenant_id, broadcast_id, status, subscriber_is_active) ON broadcast_recipients TO swenlly_assistant;
DROP POLICY IF EXISTS assistant_select ON broadcast_recipients;
CREATE POLICY assistant_select ON broadcast_recipients AS PERMISSIVE FOR SELECT TO swenlly_assistant
  USING (tenant_id = app_current_tenant());

-- 0365. pictures: the id, the owner's words for it (tokenised before they leave the process) and the facts a design carries.
-- No file name, no blob key: the assistant can name a picture, never fetch one. brand_styles: the look of a new message.
GRANT SELECT (id, tenant_id, alt_text, sha256, width, height, size_bytes, content_type, created_at, deleted_at) ON pictures TO swenlly_assistant;
DROP POLICY IF EXISTS assistant_select ON pictures;
CREATE POLICY assistant_select ON pictures AS PERMISSIVE FOR SELECT TO swenlly_assistant
  USING (tenant_id = app_current_tenant());
DROP POLICY IF EXISTS assistant_lock ON pictures;
GRANT SELECT (tenant_id, palette, accent, font, masthead, logo_picture_id) ON brand_styles TO swenlly_assistant;
DROP POLICY IF EXISTS assistant_select ON brand_styles;
CREATE POLICY assistant_select ON brand_styles AS PERMISSIVE FOR SELECT TO swenlly_assistant
  USING (tenant_id = app_current_tenant());
-- templates: owner-authored text (tokenised before it leaves the process); UPDATE only an UNSAVED assistant template.
-- `created_at` / `updated_at` are NOT NULL with no default (one clock), so the role must be able to write them
-- (doc 20 §6.4 listed neither: filed as a design gap).
GRANT SELECT (id, tenant_id, name, subject, body_text, content_version, lint_status, lint_findings, created_by_actor,
              owner_saved_at, created_at, design)
  ON templates TO swenlly_assistant;
GRANT INSERT (tenant_id, name, subject, body_text, derived_from_template_id, created_at, updated_at) ON templates TO swenlly_assistant;
GRANT UPDATE (name, subject, body_text, updated_at) ON templates TO swenlly_assistant;
DROP POLICY IF EXISTS assistant_select ON templates;
CREATE POLICY assistant_select ON templates AS PERMISSIVE FOR SELECT TO swenlly_assistant
  USING (tenant_id = app_current_tenant());
DROP POLICY IF EXISTS assistant_insert ON templates;
CREATE POLICY assistant_insert ON templates AS PERMISSIVE FOR INSERT TO swenlly_assistant
  WITH CHECK (tenant_id = app_current_tenant() AND created_by_actor = 'assistant' AND owner_saved_at IS NULL);
DROP POLICY IF EXISTS assistant_update ON templates;
CREATE POLICY assistant_update ON templates AS PERMISSIVE FOR UPDATE TO swenlly_assistant
  USING (tenant_id = app_current_tenant() AND created_by_actor = 'assistant' AND owner_saved_at IS NULL)
  WITH CHECK (tenant_id = app_current_tenant() AND created_by_actor = 'assistant' AND owner_saved_at IS NULL);

-- groups: NO `name` (the generated assistant_visible_name is NULL for an import-value group). INSERT only, no UPDATE:
-- the assistant does not rename groups (doc 20 N13).
GRANT SELECT (id, tenant_id, name_origin, assistant_visible_name, owner_saved_at, archived_at, created_at) ON groups TO swenlly_assistant;
GRANT INSERT (tenant_id, name) ON groups TO swenlly_assistant;
DROP POLICY IF EXISTS assistant_select ON groups;
CREATE POLICY assistant_select ON groups AS PERMISSIVE FOR SELECT TO swenlly_assistant
  USING (tenant_id = app_current_tenant());
DROP POLICY IF EXISTS assistant_insert ON groups;
CREATE POLICY assistant_insert ON groups AS PERMISSIVE FOR INSERT TO swenlly_assistant
  WITH CHECK (tenant_id = app_current_tenant() AND name_origin = 'assistant' AND owner_saved_at IS NULL);

GRANT SELECT (tenant_id, group_id) ON group_members TO swenlly_assistant;
DROP POLICY IF EXISTS assistant_select ON group_members;
CREATE POLICY assistant_select ON group_members AS PERMISSIVE FOR SELECT TO swenlly_assistant
  USING (tenant_id = app_current_tenant());

-- test_sends: ask for a test to the owner's own login address. NO verified_address_id and NO requested_by (pinned by a
-- trigger), no sent_to, no confirmed_by_user_id: the assistant can never name another recipient or press "הגיע".
GRANT SELECT (id, tenant_id, requested_at, sent_at, failed_at, confirmed_at) ON test_sends TO swenlly_assistant;
GRANT INSERT (tenant_id, source_kind, source_id, requested_at) ON test_sends TO swenlly_assistant;
DROP POLICY IF EXISTS assistant_select ON test_sends;
CREATE POLICY assistant_select ON test_sends AS PERMISSIVE FOR SELECT TO swenlly_assistant
  USING (tenant_id = app_current_tenant());
DROP POLICY IF EXISTS assistant_insert ON test_sends;
CREATE POLICY assistant_insert ON test_sends AS PERMISSIVE FOR INSERT TO swenlly_assistant
  WITH CHECK (tenant_id = app_current_tenant() AND requested_by = 'assistant' AND verified_address_id IS NULL);

-- jobs: the ONE job kind it can create (AI-4 in the database): a test mail to the owner, whose payload is a test-send id.
GRANT INSERT (kind, tenant_id, payload, idempotency_key, run_after, max_attempts) ON jobs TO swenlly_assistant;
GRANT SELECT (id) ON jobs TO swenlly_assistant;
DROP POLICY IF EXISTS assistant_insert ON jobs;
CREATE POLICY assistant_insert ON jobs AS PERMISSIVE FOR INSERT TO swenlly_assistant
  WITH CHECK (kind = 'send_owner_test' AND tenant_id = app_current_tenant() AND payload ?& ARRAY['testSendId']
              AND (SELECT count(*) FROM jsonb_object_keys(payload)) = 1);
DROP POLICY IF EXISTS assistant_select ON jobs;
CREATE POLICY assistant_select ON jobs AS PERMISSIVE FOR SELECT TO swenlly_assistant
  USING (kind = 'send_owner_test' AND tenant_id = app_current_tenant());

-- audit_log: append-only, named columns only (Postgres checks INSERT privilege per named column even for NULL), no SELECT.
GRANT INSERT (tenant_id, action, decision, actor_type, subject_type, subject_id, broadcast_id, detail, occurred_at)
  ON audit_log TO swenlly_assistant;
DROP POLICY IF EXISTS assistant_insert ON audit_log;
CREATE POLICY assistant_insert ON audit_log AS PERMISSIVE FOR INSERT TO swenlly_assistant
  WITH CHECK (tenant_id = app_current_tenant() AND actor_type = 'assistant');

GRANT SELECT (tenant_id, step, skipped_at) ON setup_step_skips TO swenlly_assistant;
DROP POLICY IF EXISTS assistant_select ON setup_step_skips;
CREATE POLICY assistant_select ON setup_step_skips AS PERMISSIVE FOR SELECT TO swenlly_assistant
  USING (tenant_id = app_current_tenant());

-- The assistant's own tables. History is insert-only: no UPDATE on messages (and a trigger refuses it for every role).
GRANT SELECT, INSERT, UPDATE ON assistant_conversations, assistant_turns, assistant_turn_events TO swenlly_assistant;
-- The cost ledger is insert-only for the assistant too (AppSec 81 L6): a compromised loop cannot rewrite or erase what it spent.
GRANT SELECT, INSERT         ON assistant_usage TO swenlly_assistant;
GRANT SELECT, INSERT         ON assistant_messages TO swenlly_assistant;
DO $assistant$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['assistant_conversations', 'assistant_messages', 'assistant_turns', 'assistant_turn_events', 'assistant_usage'] LOOP
    EXECUTE format('DROP POLICY IF EXISTS tenant_isolation_assistant ON %I', t);
    EXECUTE format($f$
      CREATE POLICY tenant_isolation_assistant ON %I AS PERMISSIVE FOR ALL TO swenlly_assistant
        USING (tenant_id = app_current_tenant()) WITH CHECK (tenant_id = app_current_tenant())
    $f$, t);
  END LOOP;
END
$assistant$;

-- GLOBAL: the runtime kill switch (read) and the platform's daily spend (read and add). Neither names a tenant.
GRANT SELECT (assistant_enabled) ON platform_flags TO swenlly_assistant;
GRANT SELECT, INSERT, UPDATE (cost_micros) ON assistant_platform_spend TO swenlly_assistant;

-- Views, every one security_invoker (asserted from pg_class.reloptions by the arch test): the role's column grants and
-- RLS apply underneath, so a view never widens it. v_broadcast_stats reads broadcasts and broadcast_recipients columns
-- granted above; v_setup_state itself is NOT granted (it reads test_sends.sent_to, an address).
GRANT SELECT ON v_broadcast_stats, v_assistant_setup_facts, v_assistant_compose_context TO swenlly_assistant;
