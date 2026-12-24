/**
 * AC-D2 — "A customer can only ever see their own tenant's data (isolation, same test basis as
 * AC-B1)."
 *
 * Architecture §5 specifies exactly this test and exactly this shape:
 *
 *   > For every `GET`/`POST` route under `/api/`, drive it with tenant A's session against a
 *   > resource id owned by tenant B and assert **404** (not 403 — do not confirm existence).
 *   > This is a table-driven test over the route manifest, so a new route without the check
 *   > fails.
 *
 * The route table comes from `src/http/routes.manifest.ts` and `test/arch/routes.test.ts`
 * guarantees the manifest is the whole API, so "every route" here really means every route.
 *
 * **404, not 403, and the difference matters.** A 403 says "that row exists, you may not have
 * it" — which for an id-guessing attacker is a membership oracle over another customer's
 * subscribers. A 404 says nothing. The reason the answer is 404 without any handler writing a
 * check is that `ctx.tenant()` opens the transaction on the session's tenant and RLS makes the
 * other tenant's row *invisible* rather than *forbidden* (data model §3).
 *
 * The last case is the one that would catch the subtlest bug: a route that took its tenant from
 * the request instead of the session. It sends tenant B's id in the body and in a query string
 * to routes that write, and asserts nothing of B's changes.
 */
import { after, before, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { clusterIsUp } from '../helpers/db.ts';
import { createTenant, createTestApp, type TestApp, type TestTenant } from '../helpers/app.ts';
import { api, signIn, type Session } from '../helpers/dashboard.ts';
import { API_ROUTES } from '../../src/http/routes.manifest.ts';
import type { DashboardRoute, ResourceKind } from '../../src/http/kernel.ts';
import { token } from '../helpers/db.ts';
import { configureSender } from '../helpers/broadcast.ts';
import { contentFrom } from '../../src/domain/forms/designs.ts';
import { listQuarantine } from '../../src/domain/dashboard/inbound.ts';

/** Rows of every kind a route can name, all belonging to ONE tenant. */
type Fixtures = Record<ResourceKind, string>;

async function seedResources(
  t: TestApp, tenant: TestTenant, ownerUserId: string,
): Promise<Omit<Fixtures, 'quarantine' | 'quarantine_dismiss'>> {
  const storageAccountId = await t.db.withSystem(async (tx) => (await tx.query<{ id: string }>(
    `INSERT INTO storage_accounts (provider, kind, display_name, credential_ref, root_folder_id)
     VALUES ('gdrive','private_share','central','GOOGLE_OAUTH_REFRESH_TOKEN','root')
     ON CONFLICT (provider, credential_ref) DO UPDATE SET display_name = excluded.display_name
     RETURNING id`)).rows[0]!.id);

  // Another person on the team, and an open invitation sent long enough ago to be sent again. The system role writes both.
  const team = await t.db.withSystem(async (tx) => {
    const u = await tx.query<{ id: string }>(`INSERT INTO users (email, display_name, password_hash) VALUES ($1::citext, 'עורך', 'x') RETURNING id`, [`editor@${tenant.slug}.example`]);
    await tx.query(`INSERT INTO tenant_members (tenant_id, user_id, role) VALUES ($1, $2, 'member')`, [tenant.id, u.rows[0]!.id]);
    const i = await tx.query<{ id: string }>(
      `INSERT INTO team_invites (tenant_id, email, role, code_hash, invited_by, created_at, last_sent_at, expires_at)
       VALUES ($1, $2::citext, 'member', repeat('a', 64), $3, now() - interval '1 day', now() - interval '1 day', now() + interval '6 days') RETURNING id`,
      [tenant.id, `invited@${tenant.slug}.example`, ownerUserId]);
    return { team_member: u.rows[0]!.id, team_invite: i.rows[0]!.id };
  });

  return t.db.withTenant(tenant.id, async (tx) => {
    const email = `reader@${tenant.slug}.example`;
    const sub = await tx.query<{ id: string }>(
      `INSERT INTO subscribers (tenant_id, email, consent_mode, unsubscribe_token, pending_expires_at)
       VALUES ($1,$2::citext,'double_opt_in',$3, now() + interval '7 days') RETURNING id`,
      [tenant.id, email, token(`${tenant.slug}-unsub`)]);
    const subscriberId = sub.rows[0]!.id;
    await tx.query(
      `INSERT INTO consent_records (tenant_id, subscriber_id, email, state, mode, requested_at,
          request_from_address, request_dmarc, request_raw_text, confirmed_at,
          confirmation_from_address, confirmation_dmarc, confirmation_raw_text, retain_until)
       VALUES ($1,$2,$3::citext,'confirmed','double_opt_in', now(), $3::citext,'pass','הצטרפות',
               now(), $3::citext,'pass','כן', now() + interval '7 years')`,
      [tenant.id, subscriberId, email]);
    await tx.query(`UPDATE subscribers SET status='ACTIVE' WHERE id=$1`, [subscriberId]);

    const bc = await tx.query<{ id: string }>(
      `INSERT INTO broadcasts (tenant_id, subject, body_text, lint_status,
          has_advertising_label, has_sender_identification, has_optout_instructions)
       VALUES ($1,$2,'גוף','pass',true,true,true) RETURNING id`,
      [tenant.id, `דיוור ${tenant.slug}`]);

    const file = await tx.query<{ id: string }>(
      `INSERT INTO files (tenant_id, name, size_bytes, sha256, blob_key)
       VALUES ($1,$2,1024,repeat('b',64),$3) RETURNING id`,
      [tenant.id, `${tenant.slug}.pdf`, `blob/${tenant.slug}`]);
    const fileId = file.rows[0]!.id;

    const tok = await tx.query<{ id: string }>(
      `INSERT INTO file_request_tokens (tenant_id, file_id, token) VALUES ($1,$2,$3) RETURNING id`,
      [tenant.id, fileId, token(`${tenant.slug}-file`)]);
    await tx.query(
      `INSERT INTO public_links (tenant_id, file_id, storage_account_id, external_id, link_id, url)
       VALUES ($1,$2,$3,$4,'lnk','https://example.invalid/x')`,
      [tenant.id, fileId, storageAccountId, `ext-${tenant.slug}`]);

    // A queued approval, so the approve/reject routes have a real row of B's to be denied.
    const req = await tx.query<{ id: string }>(
      `INSERT INTO file_requests (tenant_id, file_id, token_id, requester_email, dmarc_result,
          trust_basis, state)
       VALUES ($1,$2,$3,$4::citext,'pass','unknown','pending_confirmation') RETURNING id`,
      [tenant.id, fileId, tok.rows[0]!.id, `stranger@${tenant.slug}.example`]);

    // An audit row of the kind `/api/activity/messages/:id` addresses.
    const audit = await tx.query<{ id: string }>(
      `INSERT INTO audit_log (tenant_id, action, decision, actor_type, actor_email, subscriber_id, detail)
       VALUES ($1,'mail.sent','accepted','system',$2::citext,$3,'{"template":"welcome"}'::jsonb)
       RETURNING id::text AS id`,
      [tenant.id, email, subscriberId]);

    // FT-2: a staged import, so the import routes have a real row of B's to be denied.
    const imp = await tx.query<{ id: string }>(
      `INSERT INTO import_batches (tenant_id, source, status, row_count, headers, staged_expires_at)
       VALUES ($1,'file_csv','staged',0,'["email"]'::jsonb, now() + interval '72 hours') RETURNING id`, [tenant.id]);

    // FT-2 Phase 2: a group, a template and a SENT test send, so the new routes have real rows of B's.
    const grp = await tx.query<{ id: string }>(
      `INSERT INTO groups (tenant_id, name, name_origin, owner_saved_at, created_at)
       VALUES ($1,$2,'owner_typed', now(), now()) RETURNING id`, [tenant.id, `לקוחות ${tenant.slug}`]);
    await tx.query(`INSERT INTO group_members (tenant_id, group_id, subscriber_id, source, added_at) VALUES ($1,$2,$3,'manual', now())`,
      [tenant.id, grp.rows[0]!.id, subscriberId]);
    const tpl = await tx.query<{ id: string }>(
      `INSERT INTO templates (tenant_id, name, subject, body_text, created_by_actor, owner_saved_at, created_at, updated_at)
       VALUES ($1,$2,'שעות פתיחה חדשות',$3,'user', now(), now(), now()) RETURNING id`,
      [tenant.id, `תבנית ${tenant.slug}`, 'שלום,\n\nהשבוע פתחנו את החנות בשעות חדשות: ראשון עד חמישי, 9:00 עד 19:00.\nנשמח לראותכם.']);
    const ts = await tx.query<{ id: string }>(
      `INSERT INTO test_sends (tenant_id, source_kind, source_id, requested_at, sent_at)
       VALUES ($1,'neutral',NULL, now(), now()) RETURNING id`, [tenant.id]);

    // FT-2 Phase 4: a conversation and a finished turn, so the assistant routes have a real row of B's to be denied.
    // The conversation belongs to the tenant's own owner: the poll and cancel are scoped to the turn's user (AppSec 81 L4), so "the caller's own id" must be theirs.
    const conv = await tx.query<{ id: string }>(
      `INSERT INTO assistant_conversations (tenant_id, user_id, model, prompt_version, provider_project, provider_id_key_id, status, created_at, last_active_at)
       VALUES ($1,$2,'m','ft2-1','p','k','archived', now(), now()) RETURNING id`, [tenant.id, ownerUserId]);
    const trn = await tx.query<{ id: string }>(
      `INSERT INTO assistant_turns (tenant_id, conversation_id, status, started_at, deadline_at, heartbeat_at, finished_at, cap_daily_microusd, cap_monthly_microusd, upgrade_available)
       VALUES ($1,$2,'completed', now(), now(), now(), now(), 1, 1, false) RETURNING id`, [tenant.id, conv.rows[0]!.id]);

    const auto = await tx.query<{ id: string }>(
      `INSERT INTO automations (tenant_id, name, trigger_kind, created_at, updated_at) VALUES ($1,$2,'subscribed', now(), now()) RETURNING id`, [tenant.id, `סדרה ${tenant.slug}`]);

    const pic = await tx.query<{ id: string }>(
      `INSERT INTO pictures (tenant_id, id, name, alt_text, content_type, width, height, size_bytes, sha256, blob_key, created_at, updated_at)
       VALUES ($1, gen_random_uuid(), $2, 'חזית החנות', 'image/jpeg', 40, 30, 700, repeat('c',64), $3, now(), now()) RETURNING id`, [tenant.id, `תמונה ${tenant.slug}`, `picture/${tenant.slug}`]);

    const fold = await tx.query<{ id: string }>(`INSERT INTO campaign_folders (tenant_id, name, created_at) VALUES ($1,$2, now()) RETURNING id`, [tenant.id, `Folder ${tenant.slug}`]);

    const fld = await tx.query<{ id: string }>(
      `INSERT INTO subscriber_fields (tenant_id, name, kind, position, created_at) VALUES ($1,'עיר','text',0, now()) RETURNING id`, [tenant.id]);

    const key = await tx.query<{ id: string }>(
      `INSERT INTO api_keys (tenant_id, created_by_user_id, name, public_id, secret_hash, scopes, created_at) VALUES ($1,$2,'CRM',$3,$4,'{read}', now()) RETURNING id`,
      [tenant.id, ownerUserId, token(`${tenant.slug}-key`).slice(0, 16), 'ab'.repeat(32)]);
    const hook = await tx.query<{ id: string }>(
      `INSERT INTO webhook_endpoints (tenant_id, url, events, secret, created_at, updated_at) VALUES ($1,$2,'{subscriber.joined}','{}', now(), now()) RETURNING id`,
      [tenant.id, `https://${tenant.slug}.example.org/hook`]);

    // Sign-up forms: a published one, so its preview, its share panel and its people are real rows of B's.
    const content = JSON.stringify(contentFrom('simple', tenant.slug, false));
    const frm = await tx.query<{ id: string }>(
      `INSERT INTO signup_forms (tenant_id, name, token, draft, version, published_rev, created_at, updated_at) VALUES ($1,$2,$3,$4::jsonb,NULL,NULL, now(), now()) RETURNING id`,
      [tenant.id, `טופס ${tenant.slug}`, token(`${tenant.slug}-form`), content]);
    await tx.query(`INSERT INTO signup_form_versions (tenant_id, form_id, version, content, created_at) VALUES ($1,$2,1,$3::jsonb, now())`, [tenant.id, frm.rows[0]!.id, content]);
    await tx.query(`UPDATE signup_forms SET version = 1, published_rev = 1, status = 'active' WHERE id = $1`, [frm.rows[0]!.id]);

    return {
      ...team,
      api_key: key.rows[0]!.id,
      webhook: hook.rows[0]!.id,
      signup_form: frm.rows[0]!.id,
      picture: pic.rows[0]!.id,
      campaign_folder: fold.rows[0]!.id,
      subscriber_field: fld.rows[0]!.id,
      automation: auto.rows[0]!.id,
      assistant_turn: trn.rows[0]!.id,
      group: grp.rows[0]!.id,
      template: tpl.rows[0]!.id,
      test_send: ts.rows[0]!.id,
      import: imp.rows[0]!.id,
      subscriber: subscriberId,
      broadcast: bc.rows[0]!.id,
      file: fileId,
      file_request: req.rows[0]!.id,
      audit: audit.rows[0]!.id,
    };
  });
}

/**
 * `inbound_messages`/`inbound_quarantine` are DUAL-class tables: `swenlly_app` holds only
 * SELECT(+UPDATE on quarantine, for the release/dismiss actions) — never INSERT, by design (the
 * real pipeline writes these on the SYSTEM pool, before any tenant is trusted). So, unlike every
 * other fixture row above, these are written on the system pool, exactly as the pipeline itself
 * would — not a test shortcut. Two SEPARATE rows, one per `label`: release and dismiss are
 * mutually exclusive dispositions of one row, so the "answers 200 for the caller's own id" smoke
 * test (which drives every route of a kind against ONE shared id) needs its own row per kind —
 * see `kernel.ts`'s `ResourceKind` doc for `quarantine_dismiss`.
 *
 * RT3-03 (AI red team, pass 3): the id this fixture hands back to the sweep is obtained the SAME
 * way an operator's own client would have to — through `listQuarantine` (the function behind
 * `GET /api/inbound`) — rather than straight off the INSERT's own `RETURNING id`. Before this
 * change the fixture minted `inbound_quarantine.id` directly and the sweep never noticed that the
 * list endpoint handed out a DIFFERENT id (`inbound_messages.id`) that the release/dismiss routes
 * refused with a 404 for every row, always — exactly the "a gate that has never been observed to
 * fail has not been tested" shape CLAUDE.md §3 names. `listQuarantine` now returns
 * `quarantineId` (`inbound_quarantine.id`) alongside `id` (`inbound_messages.id`, kept for
 * backward compatibility) — see `domain/dashboard/inbound.ts`.
 */
async function seedQuarantine(t: TestApp, tenant: TestTenant, label: string): Promise<string> {
  const inboundMessageId = await t.db.withSystem(async (tx) => {
    const inboundMsg = await tx.query<{ id: string }>(
      `INSERT INTO inbound_messages (provider_message_id, recipient, tenant_id, from_address,
          dmarc, auth_source, received_at, purge_after)
       VALUES ($1,$2,$3,$4::citext,'fail','header', now(), now() + interval '14 days') RETURNING id`,
      [`acd2-${tenant.slug}-${label}`, tenant.address(), tenant.id, `spoof@${tenant.slug}.example`]);
    await tx.query(
      `INSERT INTO inbound_quarantine (inbound_message_id, tenant_id, from_address, dmarc, auth_source, reason)
       VALUES ($1,$2,$3::citext,'fail','header','dmarc_not_pass: acd2 fixture')`,
      [inboundMsg.rows[0]!.id, tenant.id, `spoof@${tenant.slug}.example`]);
    return inboundMsg.rows[0]!.id;
  });
  // The client's own path: list the tenant's quarantine and pick out THIS row's quarantineId.
  const listed = await t.db.withTenant(tenant.id, (tx) => listQuarantine(tx, 500));
  const row = listed.find((r) => r.id === inboundMessageId);
  if (!row) throw new Error(`seedQuarantine: fixture row for ${tenant.slug}/${label} not in listQuarantine`);
  return row.quarantineId;
}

describe('AC-D2: a customer sees only their own tenant', () => {
  let t: TestApp;
  let shop: TestTenant; let yeshiva: TestTenant;
  let shopRows: Fixtures; let yeshivaRows: Fixtures;
  let shopSession: Session;

  const parameterised = API_ROUTES.filter(
    (r): r is DashboardRoute => r.auth === 'session' && r.resourceParam !== undefined);

  before(async () => {
    assert.ok(clusterIsUp(), 'the PostgreSQL cluster must be running: bash scripts/db-up.sh');
    t = await createTestApp({ label: 'acd2' });
    shop = await createTenant(t.db, 'shop');
    yeshiva = await createTenant(t.db, 'yeshiva');
    // Sign in first: the assistant fixture's conversation belongs to each tenant's owner (the poll is scoped to the turn's user).
    shopSession = await signIn(t, shop);
    // A second owner exists on the other tenant; its rows must stay invisible to shop.
    const yeshivaSession = await signIn(t, yeshiva);
    shopRows = {
      ...await seedResources(t, shop, shopSession.userId),
      quarantine: await seedQuarantine(t, shop, 'release'),
      quarantine_dismiss: await seedQuarantine(t, shop, 'dismiss'),
    };
    yeshivaRows = {
      ...await seedResources(t, yeshiva, yeshivaSession.userId),
      quarantine: await seedQuarantine(t, yeshiva, 'release'),
      quarantine_dismiss: await seedQuarantine(t, yeshiva, 'dismiss'),
    };
    // A template save lints with the real footer, so the sender identity must exist (as for any owner).
    await configureSender(t.db, shop.id); await configureSender(t.db, yeshiva.id);
  });
  after(async () => { await t?.drop(); });

  it('finds routes to test (the manifest is not empty)', () => {
    assert.ok(parameterised.length >= 8,
      `expected the parameterised dashboard routes, found ${parameterised.length}`);
  });

  it("every parameterised route answers 404 for the OTHER tenant's id", async () => {
    const failures: string[] = [];
    for (const route of parameterised) {
      const id = yeshivaRows[route.resource!];
      const url = route.url.replace(`:${route.resourceParam}`, id);
      const res = await api(t, shopSession, route.method, url);
      if (res.status !== 404) {
        failures.push(`${route.method} ${url} → ${res.status} (expected 404) ${JSON.stringify(res.body)}`);
      }
    }
    assert.deepEqual(failures, [],
      'a route leaked the existence of another tenant\'s row; 403 is as wrong as 200 here');
  });

  it('every list endpoint returns only the caller\'s rows', async () => {
    const subs = await api<{ rows: { email: string }[] }>(t, shopSession, 'GET', '/api/subscribers');
    assert.equal(subs.status, 200);
    assert.ok(subs.body.rows.length > 0, 'shop must see its own subscriber');
    assert.ok(subs.body.rows.every((r) => r.email.endsWith('@shop.example')),
      `leaked another tenant's addresses: ${JSON.stringify(subs.body.rows)}`);

    const broadcasts = await api<{ rows: { subject: string }[] }>(t, shopSession, 'GET', '/api/broadcasts');
    assert.deepEqual(broadcasts.body.rows.map((b) => b.subject), ['דיוור shop']);

    const files = await api<{ files: { name: string }[] }>(t, shopSession, 'GET', '/api/files');
    assert.deepEqual(files.body.files.map((f) => f.name), ['shop.pdf']);

    const inbound = await api<{ approvals: { requesterEmail: string }[] }>(t, shopSession, 'GET', '/api/inbound');
    assert.ok(inbound.body.approvals.every((a) => a.requesterEmail.endsWith('@shop.example')));

    const ledger = await api<{ rows: { fileName: string }[] }>(t, shopSession, 'GET', '/api/file-log');
    assert.ok(ledger.body.rows.every((r) => r.fileName === 'shop.pdf'));
  });

  it('counters count only the caller\'s subscribers', async () => {
    const home = await api<{ counters: { active: number; total: number } }>(t, shopSession, 'GET', '/api/home');
    assert.equal(home.status, 200);
    // One ACTIVE subscriber was seeded per tenant. A leak would show two.
    assert.equal(home.body.counters.active, 1);
    assert.equal(home.body.counters.total, 1);
  });

  it('a forged tenant_id in the body or the query is ignored (the tenant comes from the session)', async () => {
    // The strongest form of the bug this guards against: a handler that trusted a caller-supplied
    // tenant id. If any route did, THIS is where it would surface as a 200 or a mutation.
    const forged = { tenantId: yeshiva.id, tenant_id: yeshiva.id, subscriberId: yeshivaRows.subscriber };

    const unsub = await api(t, shopSession, 'POST',
      `/api/subscribers/${yeshivaRows.subscriber}/unsubscribe?tenantId=${yeshiva.id}`, forged);
    assert.equal(unsub.status, 404);

    const approve = await api(t, shopSession, 'POST',
      `/api/inbound/approvals/${yeshivaRows.file_request}/approve`, { ...forged, remember: true });
    assert.equal(approve.status, 404);

    const settings = await api(t, shopSession, 'PATCH', '/api/settings',
      { ...forged, displayName: 'hijacked' });
    assert.equal(settings.status, 200, 'the caller may of course rename their OWN tenant');

    // …and none of it touched the other tenant.
    const other = await t.db.withTenant(yeshiva.id, async (tx) => ({
      name: (await tx.query<{ display_name: string }>(
        `SELECT display_name FROM tenants WHERE id = $1`, [yeshiva.id])).rows[0]!.display_name,
      subscriberStatus: (await tx.query<{ status: string }>(
        `SELECT status::text AS status FROM subscribers WHERE id = $1`,
        [yeshivaRows.subscriber])).rows[0]!.status,
      requestState: (await tx.query<{ state: string }>(
        `SELECT state::text AS state FROM file_requests WHERE id = $1`,
        [yeshivaRows.file_request])).rows[0]!.state,
      allowlist: (await tx.query<{ n: string }>(
        `SELECT count(*)::text AS n FROM requester_allowlist`)).rows[0]!.n,
    }));
    assert.equal(other.name, yeshiva.displayName, "the other tenant's name was changed");
    assert.equal(other.subscriberStatus, 'ACTIVE', "the other tenant's subscriber was unsubscribed");
    assert.equal(other.requestState, 'pending_confirmation', "the other tenant's request was resolved");
    assert.equal(other.allowlist, '0', "an address was added to the other tenant's allowlist");
  });

  it("a session cookie cannot be pointed at another tenant by editing it", async () => {
    // A tampered cookie is not a valid session key, so it resolves to nothing at all.
    const tampered: Session = { ...shopSession, cookie: `${shopSession.cookie}tampered` };
    const res = await api(t, tampered, 'GET', '/api/home');
    assert.equal(res.status, 401);
  });

  it('the consent proof of another tenant is not readable, and the caller\'s own is', async () => {
    const mine = await api<{ proof: { requestRawText: string | null } }>(
      t, shopSession, 'GET', `/api/subscribers/${shopRows.subscriber}/consent-proof`);
    assert.equal(mine.status, 200);
    assert.equal(mine.body.proof.requestRawText, 'הצטרפות');

    const theirs = await api(
      t, shopSession, 'GET', `/api/subscribers/${yeshivaRows.subscriber}/consent-proof`);
    assert.equal(theirs.status, 404);
  });
  /**
   * Runs LAST on purpose. Two of these routes are state-changing — `unsubscribe` and the
   * approval queue's `approve` — so driving them against the caller's own rows mutates the very
   * fixtures the read assertions above depend on. Ordering the mutation after the reads is
   * cheaper and clearer than seeding a second, parallel set of rows nobody else looks at.
   */
  it("the SAME routes answer 200 for the caller's own id — the 404s are isolation, not breakage", async () => {
    const failures: string[] = [];
    for (const route of parameterised) {
      const id = shopRows[route.resource!];
      const url = route.url.replace(`:${route.resourceParam}`, id);
      const probe = route.ownIdProbe;
      const res = await api(t, shopSession, route.method, url, probe?.body);
      const expected = probe?.expectStatus ?? 200;
      if (res.status !== expected) {
        failures.push(`${route.method} ${url} → ${res.status} (expected ${expected}) ${JSON.stringify(res.body)}`);
      }
    }
    assert.deepEqual(failures, [],
      'a 404 for every id would pass the isolation test while proving nothing');
  });
});
