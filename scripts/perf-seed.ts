/**
 * scripts/perf-seed.ts — bulk-load one tenant at MVP-scale ceiling, plus two noisy neighbours, on
 * a dedicated database (never dev, never test), so scripts/perf-run.ts can measure real query
 * plans under the same roles and RLS policies the app uses.
 *
 * PREREQUISITES (never automated here — this script never creates or migrates a database):
 *
 *   psql -h /tmp/pgsock -p 55432 -U postgres -d postgres -c \
 *     "CREATE DATABASE swenlly_perf OWNER swenlly_owner ENCODING 'UTF8'"
 *   psql -h /tmp/pgsock -p 55432 -U postgres -d swenlly_perf -c \
 *     "REVOKE ALL ON SCHEMA public FROM PUBLIC;" -c \
 *     "GRANT ALL ON SCHEMA public TO swenlly_owner;" -c \
 *     "GRANT USAGE ON SCHEMA public TO swenlly_app, swenlly_system, swenlly_secrets;" -c \
 *     "GRANT CONNECT ON DATABASE swenlly_perf TO swenlly_app, swenlly_system, swenlly_secrets;"
 *   PGHOST=/tmp/pgsock PGPORT=55432 npx tsx scripts/migrate.ts --database swenlly_perf
 *
 * (The three GRANT/REVOKE lines are exactly what scripts/db-up.sh does for the dev and test-
 * template databases — reproduced by hand here because db-up.sh itself must never be invoked
 * against the shared cluster from this tool.)
 *
 * Then:
 *
 *   PGHOST=/tmp/pgsock PGPORT=55432 npx tsx scripts/perf-seed.ts
 *
 * Idempotent-ish: re-running DROPS and recreates the three perf tenants by slug (and everything
 * that cascades from them) before reseeding, so a second run reproduces the same shape rather
 * than doubling it. It does not touch any other database.
 *
 * WHY BULK INSERT…SELECT rather than a loop of individual INSERTs: at 10k subscribers, 100k audit
 * rows, 20k file_requests, 50k inbound_messages, 100k jobs, 100k rate_counters and 100k
 * webhook_nonces, one round trip per row would dominate wall-clock time before a single byte of
 * seeded data existed. Every table below is loaded with `generate_series` + a handful of
 * set-based INSERT…SELECT / UPDATE statements, which is also what a real bulk-import path in this
 * product would look like. Row-level triggers still fire per row (subscribers_guard_status,
 * broadcast_recipients_guard_insert, …) — that is intentional: this seed goes through the SAME
 * roles and the SAME triggers the app does, so a query measured against it afterwards sees the
 * same table shape the app would produce, not a shortcut around it.
 */
import { withClient, withSystemTx, withTenantTx, PERF_DB } from './perf-lib.ts';

const t0 = Date.now();
const log = (msg: string): void => {
  process.stdout.write(`[${((Date.now() - t0) / 1000).toFixed(1)}s] ${msg}\n`);
};

// -------------------------------------------------------------------------------------------
// Scale. BIG is the tenant every measurement in perf-run.ts targets; N1/N2 are noisy neighbours
// that share the GLOBAL and DUAL-class tables (audit_log, inbound_messages, jobs, rate_counters,
// webhook_nonces) so a query that forgets to scope itself, or scopes itself but still has to walk
// past other tenants' rows to find its own (the audit_log feed bug — see docs/review/27), shows up
// against a realistic amount of "someone else's" traffic rather than an empty table.
// -------------------------------------------------------------------------------------------
const BIG = {
  slug: 'perfbig',
  active: 9500, pending: 300, unsubscribed: 150, bounced: 50, // = 10,000
  broadcasts: 50,
  files: 200, hotFiles: 5, fileRequests: 20_000,
  inboundMessages: 50_000,
};
const NEIGHBOUR_A = { slug: 'perfn1', active: 900, pending: 40, unsubscribed: 40, bounced: 20, broadcasts: 10, files: 40, hotFiles: 2, fileRequests: 2_000, inboundMessages: 10_000 };
const NEIGHBOUR_B = { slug: 'perfn2', active: 900, pending: 40, unsubscribed: 40, bounced: 20, broadcasts: 10, files: 40, hotFiles: 2, fileRequests: 2_000, inboundMessages: 10_000 };

const AUDIT_TOTAL = 160_000;           // interleaved across the three tenants, id-order = time-order
const JOBS_TOTAL = 100_000;            // terminal jobs — fix round 4's forever-unique index
const RATE_COUNTER_ROWS = 100_000;     // old windows, for purge_old_rate_counters
const WEBHOOK_NONCE_ROWS = 100_000;    // old nonces, for purge_expired_webhook_nonces

// FEED_ACTIONS mirrors apps/api/src/domain/dashboard/feed.ts's ACTION_MAP keys. Kept in sync by
// hand (this script does not import product code, on purpose — a perf harness that imports the
// domain it is measuring can silently start measuring something else after a refactor); if the
// feed's action list changes, update this array too.
const FEED_ACTIONS = [
  'subscribe.requested', 'subscribe.confirmed', 'unsubscribe.applied',
  'broadcast.sent', 'broadcast.settled', 'file_share.granted', 'file_request.approved',
  'file_request.rejected', 'inbound.quarantined',
];
// Present in audit_log but deliberately NOT in ACTION_MAP — realistic "half the log is filtered
// out of the feed" mix (every send writes one of these, per apps/api/src/domain/mail/send.ts).
const NON_FEED_ACTIONS = ['mail.sent', 'mail.send_failed', 'dashboard.login'];
const ALL_ACTIONS = [...FEED_ACTIONS, ...NON_FEED_ACTIONS];

async function setupHelpers(): Promise<void> {
  log('helpers: perf_rand_token(), perf_token_seq');
  await withClient('swenlly_owner', async (c) => {
    await c.query(`CREATE SEQUENCE IF NOT EXISTS perf_token_seq`);
    // Deterministic and GENUINELY collision-free (a direct base-32 encoding of the seed, not a
    // hash — an earlier hash-mix version collided every 16 seeds because the multiplier used was
    // not coprime enough with the 5-bit mask, which is exactly the kind of bug a seed script must
    // not ship silently: it was caught by the very unique-constraint violation it would otherwise
    // have produced under real load). 13 base-32 digits (65 bits, no realistic seed overflows
    // that) left-padded with a fixed prefix to the 26-char length the CHECK
    // (`^[a-z2-7]{26}$`) requires. Not cryptographic — it does not need to be.
    await c.query(`
      CREATE OR REPLACE FUNCTION perf_rand_token(seed bigint) RETURNS text
      LANGUAGE sql IMMUTABLE AS $$
        SELECT 'aaaaaaaaaaaaa' || string_agg(
          substr('abcdefghijklmnopqrstuvwxyz234567', (((seed >> (5 * k)) & 31)::int) + 1, 1),
          '' ORDER BY k DESC)
        FROM generate_series(0, 12) k
      $$;
    `);
    await c.query(`GRANT USAGE, SELECT ON SEQUENCE perf_token_seq TO swenlly_app, swenlly_system`);
    await c.query(`GRANT EXECUTE ON FUNCTION perf_rand_token(bigint) TO swenlly_app, swenlly_system`);
    // db/policies/rls.sql deliberately does not grant swenlly_system DELETE on `tenants` (only
    // the platform provisioning path — INSERT/UPDATE — needs it in the real product). This perf
    // sandbox re-seeds by deleting its own tenants by slug, which needs that one extra grant; it
    // is local to swenlly_perf and never touches db/policies/rls.sql or any other database.
    await c.query(`GRANT DELETE ON tenants TO swenlly_system`);
  });
}

/**
 * There is deliberately NO delete-and-reseed path. `outbound_sends` and `audit_log` are
 * append-only BY TRIGGER (`forbid_update_delete`), and that trigger fires on every delete
 * including one Postgres generates internally to satisfy `ON DELETE CASCADE` from `tenants` — so
 * a real `DELETE FROM tenants` for a tenant that has ever sent a broadcast is refused by the same
 * invariant that makes the send log trustworthy in production (where a tenant is "closed" via
 * `tenants.status`, never physically deleted). Fighting that from a seed script would mean
 * disabling a safety trigger to seed a PERFORMANCE fixture — exactly backwards. So: run this
 * against a database this script has never touched before. To reseed, drop and recreate it
 * (the two `psql` lines + the migrate.ts line at the top of this file), or connect to a fresh
 * SWENLLY_PERF_DB name.
 */
async function refuseIfAlreadySeeded(): Promise<void> {
  const exists = await withSystemTx(async (c) => {
    const r = await c.query<{ n: string }>(
      `SELECT count(*)::text AS n FROM tenants WHERE slug IN ('perfbig','perfn1','perfn2')`);
    return Number(r.rows[0]!.n) > 0;
  });
  if (exists) {
    throw new Error(
      `${PERF_DB} already has perf tenants seeded. This script never deletes (see the comment ` +
      `above refuseIfAlreadySeeded) — drop and recreate the database to reseed:\n` +
      `  psql -h ${process.env.PGHOST ?? '/tmp/pgsock'} -p ${process.env.PGPORT ?? '55432'} -U postgres -d postgres -c 'DROP DATABASE ${PERF_DB}'\n` +
      `  (then the CREATE DATABASE / GRANT / migrate.ts steps at the top of this file again)`);
  }
}

async function seedStorageAccount(): Promise<string> {
  return withSystemTx(async (c) => {
    const r = await c.query<{ id: string }>(
      `INSERT INTO storage_accounts (provider, kind, display_name, credential_ref, root_folder_id)
       VALUES ('gdrive','private_share','perf drive','PERF_GOOGLE_TOKEN','root')
       ON CONFLICT (provider, credential_ref) DO UPDATE SET display_name = excluded.display_name
       RETURNING id`);
    return r.rows[0]!.id;
  });
}

type TenantIds = { id: string; userId: string };

async function seedTenantShell(slug: string): Promise<TenantIds> {
  return withSystemTx(async (c) => {
    const t = await c.query<{ id: string }>(
      `INSERT INTO tenants (slug, display_name, owner_email) VALUES ($1,$2,$3) RETURNING id`,
      [slug, `${slug} perf co`, `owner@${slug}.example`]);
    const tenantId = t.rows[0]!.id;
    const u = await c.query<{ id: string }>(
      `INSERT INTO users (email, password_hash, display_name) VALUES ($1,'argon2id$fake',$2) RETURNING id`,
      [`owner@${slug}.example`, `${slug} owner`]);
    const userId = u.rows[0]!.id;
    // RT4-05 (fix round 7B): the FIRST membership row for a brand-new tenant now has to be
    // written on the SYSTEM pool, not swenlly_app's — `swenlly_app`'s INSERT on `tenant_members`
    // is revoked, and the owner-only WITH CHECK the remaining grant carries has no pre-existing
    // owner to satisfy for a tenant just created in this same transaction. Matches
    // `apps/api/test/helpers/seed.ts` and `domain/auth/login.ts#createOwnerUser`'s own fix.
    await c.query(`INSERT INTO tenant_members (tenant_id, user_id, role) VALUES ($1,$2,'owner')`,
      [tenantId, userId]);
    return { id: tenantId, userId };
  });
}

type Spec = typeof BIG;

/** Subscribers, consent, suppressions. Everything else in this file depends on the ids this makes. */
async function seedSubscribers(tenantId: string, slug: string, spec: Spec): Promise<void> {
  await withTenantTx(tenantId, async (c) => {
    // One suppression row per tenant at a name that never collides with a seeded cohort, so it
    // never accidentally blocks an activation below.
    await c.query(
      `INSERT INTO suppressions (tenant_id, email, reason) VALUES ($1,$2,'hard_bounce')`,
      [tenantId, `zz-bounced@${slug}.example`]);

    const insertCohort = async (prefix: string, n: number, pendingDays: string) => {
      if (n === 0) return;
      // `created_at` is spread one second apart per row, NOT left at its DEFAULT now(): a plain
      // `DEFAULT now()` is evaluated ONCE for the whole statement, so a single bulk INSERT would
      // give every row in the cohort the exact same timestamp. listSubscribers()'s keyset cursor
      // is `created_at <$cursor` with no id tiebreaker in the cursor itself — a real batch of
      // same-instant rows would make every page past the first SILENTLY DROP the tied rows
      // (worth a footnote in the report; not this script's bug to fix). Spreading it here is both
      // what makes "page 500" a real, reachable, correctly-answered request and a more honest
      // model of subscribers who signed up over real time.
      await c.query(
        `INSERT INTO subscribers (tenant_id, email, consent_mode, source, unsubscribe_token,
            pending_expires_at, created_at)
         SELECT $1, $2 || g || '@' || $3 || '.example', 'double_opt_in', 'import',
                perf_rand_token(nextval('perf_token_seq')), now() + ${pendingDays},
                now() - (g || ' seconds')::interval
           FROM generate_series(1, $4) g`,
        [tenantId, prefix, slug, n]);
    };
    await insertCohort('active', spec.active, `interval '7 days'`);
    await insertCohort('pending', spec.pending, `(CASE WHEN g % 5 = 0 THEN interval '-2 days' ELSE interval '7 days' END)`);
    await insertCohort('unsub', spec.unsubscribed, `interval '7 days'`);
    await insertCohort('bounced', spec.bounced, `interval '7 days'`);

    // Confirmed consent for the 'active' cohort — required before the status flip below.
    await c.query(
      `INSERT INTO consent_records (tenant_id, subscriber_id, email, state, mode, requested_at,
          request_from_address, request_dmarc, request_raw_text, confirmed_at,
          confirmation_from_address, confirmation_dmarc, confirmation_raw_text, retain_until)
       SELECT tenant_id, id, email, 'confirmed', 'double_opt_in',
              created_at, email, 'pass', 'הצטרפות', created_at, email, 'pass', 'כן',
              now() + interval '7 years'
         FROM subscribers WHERE tenant_id = $1 AND email::text LIKE 'active%'`,
      [tenantId]);
    await c.query(
      `UPDATE subscribers SET status = 'ACTIVE' WHERE tenant_id = $1 AND email::text LIKE 'active%'`,
      [tenantId]);
    // PENDING -> UNSUBSCRIBED / BOUNCED needs no consent record (the guard only gates -> ACTIVE).
    await c.query(
      `UPDATE subscribers SET status = 'UNSUBSCRIBED' WHERE tenant_id = $1 AND email::text LIKE 'unsub%'`,
      [tenantId]);
    await c.query(
      `UPDATE subscribers SET status = 'BOUNCED' WHERE tenant_id = $1 AND email::text LIKE 'bounced%'`,
      [tenantId]);
  });
}

/** 50 broadcasts (10) for BIG/each neighbour; #1 addresses every ACTIVE subscriber. */
async function seedBroadcasts(tenantId: string, userId: string, spec: Spec): Promise<void> {
  await withTenantTx(tenantId, async (c) => {
    const bc = await c.query<{ id: string }>(
      `INSERT INTO broadcasts (tenant_id, subject, body_text, created_by, lint_status,
          has_advertising_label, has_sender_identification, has_optout_instructions, created_at)
       SELECT $1, 'עדכון מספר ' || g, 'גוף ההודעה למספר ' || g, $2, 'pass', true, true, true,
              now() - (g || ' hours')::interval
         FROM generate_series(1, $3) g
       RETURNING id`,
      [tenantId, userId, spec.broadcasts]);
    const ids = bc.rows.map((r) => r.id);

    for (let i = 0; i < ids.length; i++) {
      const broadcastId = ids[i]!;
      // Broadcast 0 ("the biggest") addresses every ACTIVE subscriber; the rest get a varied,
      // smaller slice, so the tenant's TOTAL broadcast_recipients is realistically large (tens of
      // thousands) without every broadcast being maximal — that spread is what makes
      // v_broadcast_stats's un-pushed-down aggregation (docs/review/27, fix #1) show up: the view
      // has to aggregate ALL of it to answer a 50-row list.
      const recipientCount = i === 0 ? spec.active : 200 + ((i * 337) % Math.max(1, spec.active - 200));
      await c.query(
        `INSERT INTO broadcast_recipients (tenant_id, broadcast_id, subscriber_id)
         SELECT $1, $2, id FROM subscribers
          WHERE tenant_id = $1 AND status = 'ACTIVE' AND is_test = false
          ORDER BY id LIMIT $3`,
        [tenantId, broadcastId, recipientCount]);

      // A realistic outcome mix, assigned deterministically from a hash of the row id so it is
      // reproducible across re-seeds without a slow per-row random() plan.
      await c.query(
        `UPDATE broadcast_recipients
            SET status = (CASE
                 WHEN b < 70 THEN 'delivered' WHEN b < 85 THEN 'sent' WHEN b < 90 THEN 'bounced'
                 WHEN b < 93 THEN 'complained' WHEN b < 97 THEN 'failed' ELSE 'queued' END)::recipient_status,
                sent_at = CASE WHEN b < 90 THEN now() - (b || ' minutes')::interval ELSE NULL END,
                delivered_at = CASE WHEN b < 70 THEN now() - (b || ' minutes')::interval ELSE NULL END,
                failed_at = CASE WHEN b BETWEEN 85 AND 97 THEN now() - (b || ' minutes')::interval ELSE NULL END,
                skip_reason = CASE WHEN b BETWEEN 90 AND 97 THEN 'provider refused: mailbox unavailable' ELSE NULL END
           FROM (SELECT id, (('x' || substr(md5(id::text), 1, 6))::bit(24)::int % 100) AS b
                   FROM broadcast_recipients WHERE tenant_id = $1 AND broadcast_id = $2) x
          WHERE broadcast_recipients.tenant_id = $1 AND broadcast_recipients.id = x.id`,
        [tenantId, broadcastId]);

      await c.query(
        `INSERT INTO outbound_sends (tenant_id, provider, provider_message_id, message_class,
            broadcast_id, broadcast_recipient_id, subscriber_id, email, sent_at)
         SELECT $1, 'brevo', 'perf-send-' || id, 'broadcast', $2, id, subscriber_id, email,
                coalesce(sent_at, delivered_at, now() - interval '40 days')
           FROM broadcast_recipients
          WHERE tenant_id = $1 AND broadcast_id = $2 AND status IN ('sent','delivered','bounced','complained')`,
        [tenantId, broadcastId]);

      await c.query(
        `INSERT INTO delivery_events (tenant_id, provider_event_id, event_type, email, broadcast_id,
            broadcast_recipient_id, occurred_at, reason)
         SELECT $1, 'perf-evt-' || id,
                (CASE status WHEN 'bounced' THEN 'hard_bounce' WHEN 'complained' THEN 'complaint'
                             ELSE 'blocked' END)::delivery_event_type,
                email, $2, id, coalesce(failed_at, now()), skip_reason
           FROM broadcast_recipients
          WHERE tenant_id = $1 AND broadcast_id = $2 AND status IN ('bounced','complained','failed')`,
        [tenantId, broadcastId]);

      const recipRow = await c.query<{ n: string }>(
        `SELECT count(*)::text AS n FROM broadcast_recipients WHERE tenant_id=$1 AND broadcast_id=$2`,
        [tenantId, broadcastId]);
      await c.query(
        `UPDATE broadcasts
            SET status = 'sent', materialized_at = created_at, started_at = created_at,
                completed_at = created_at + interval '20 minutes', recipient_count = $3
          WHERE tenant_id = $1 AND id = $2`,
        [tenantId, broadcastId, Number(recipRow.rows[0]!.n)]);
    }
  });
}

/** Files, tokens, copy rotation on the first `hotFiles`, requests and shares (AC-F7 ledger). */
async function seedFiles(tenantId: string, userId: string, storageAccountId: string, slug: string, spec: Spec): Promise<void> {
  await withTenantTx(tenantId, async (c) => {
    const files = await c.query<{ id: string }>(
      `INSERT INTO files (tenant_id, name, size_bytes, sha256, blob_key, created_by, created_at)
       SELECT $1, 'file-' || g || '.pdf', 1000000 + g, encode(sha256(('perf-' || $2 || g)::bytea), 'hex'),
              'blob/' || $2 || '/' || g, $3, now() - (g || ' hours')::interval
         FROM generate_series(1, $4) g
       RETURNING id`,
      [tenantId, slug, userId, spec.files]);
    const fileIds = files.rows.map((r) => r.id);

    const tokens = await c.query<{ id: string; file_id: string }>(
      `INSERT INTO file_request_tokens (tenant_id, file_id, token)
       SELECT $1, unnest($2::uuid[]), perf_rand_token(nextval('perf_token_seq'))
       RETURNING id, file_id`,
      [tenantId, fileIds]);
    const tokenByFile = new Map(tokens.rows.map((r) => [r.file_id, r.id]));

    // Every file gets one active copy. The first `hotFiles` ALSO get a RETIRED predecessor, so
    // the AC-F7 ledger's "copy N" ordinal (domain/dashboard/files.ts's `copy_ordinal` subquery)
    // has real rotation history to walk, not just the single-copy common case.
    for (let i = 0; i < fileIds.length; i++) {
      const fileId = fileIds[i]!;
      const hot = i < spec.hotFiles;
      let activeCopyId: string;
      let oldCopyId: string | null = null;
      if (hot) {
        const old = await c.query<{ id: string }>(
          `INSERT INTO file_copies (tenant_id, file_id, storage_account_id, external_id, state,
              activated_at, retired_at, share_count, created_at)
           VALUES ($1,$2,$3,$4,'retired', now() - interval '20 days', now() - interval '10 days', 200,
                   now() - interval '20 days')
           RETURNING id`,
          [tenantId, fileId, storageAccountId, `perf-${slug}-${i}-copy1`]);
        oldCopyId = old.rows[0]!.id;
      }
      const active = await c.query<{ id: string }>(
        `INSERT INTO file_copies (tenant_id, file_id, storage_account_id, external_id, state,
            activated_at, created_at)
         VALUES ($1,$2,$3,$4,'active', now() - interval '9 days', $5)
         RETURNING id`,
        [tenantId, fileId, storageAccountId, `perf-${slug}-${i}-copy2`, hot ? new Date(Date.now() - 9 * 86_400_000) : new Date()]);
      activeCopyId = active.rows[0]!.id;
      await c.query(
        `INSERT INTO copy_intents (tenant_id, file_id, from_copy_id, reason, state, new_copy_id)
         VALUES ($1,$2,$3,$4,'done',$5)`,
        [tenantId, fileId, oldCopyId, oldCopyId ? 'quota' : 'first_copy', activeCopyId]);

      // file_requests + file_shares. Hot files get a much bigger share of the tenant's 20k
      // requests (rotation + volume together, on the same handful of files, is the realistic
      // "one popular course PDF" shape rather than requests spread perfectly evenly).
      const share = hot
        ? Math.floor((spec.fileRequests * 0.5) / spec.hotFiles)
        : Math.floor((spec.fileRequests * 0.5) / (spec.files - spec.hotFiles));
      if (share === 0) continue;
      const tokenId = tokenByFile.get(fileId)!;
      await c.query(
        `INSERT INTO file_requests (tenant_id, file_id, token_id, requester_email, dmarc_result,
            trust_basis, state, created_at, resolved_at, lane_id, denial_reason)
         SELECT $1, $2::uuid, $3, 'req-' || $4 || '-' || g || '@requester.example', 'pass',
                (CASE WHEN b < 60 THEN 'subscriber' WHEN b < 80 THEN 'confirmed'
                      WHEN b < 90 THEN 'allowlist' ELSE 'unknown' END)::requester_trust,
                (CASE WHEN b < 80 THEN 'granted' WHEN b < 90 THEN 'pending_confirmation'
                      ELSE 'denied' END)::file_request_state,
                now() - (g || ' minutes')::interval,
                (CASE WHEN b < 90 THEN now() - (g || ' minutes')::interval ELSE NULL END),
                (CASE WHEN b < 80 THEN (CASE WHEN b < 40 THEN 'private_share' ELSE 'attachment' END)::delivery_lane ELSE NULL END),
                (CASE WHEN b >= 90 THEN 'requester identity could not be established' ELSE NULL END)
           FROM (SELECT g, (('x' || substr(md5(g::text || $2::text), 1, 6))::bit(24)::int % 100) AS b
                   FROM generate_series(1, $5) g) x`,
        [tenantId, fileId, tokenId, i, share]);

      // Shares for the granted, private_share-lane requests: point the FIRST half (by created_at)
      // at the retired copy and the rest at the active one, when the file is hot — that is what
      // gives "who has received this file" a genuine copy-2-vs-copy-1 split to report.
      const grantedRows = await c.query<{ id: string }>(
        `SELECT id FROM file_requests
          WHERE tenant_id = $1 AND file_id = $2 AND state = 'granted' AND lane_id = 'private_share'
          ORDER BY created_at`,
        [tenantId, fileId]);
      const granted = grantedRows.rows;
      if (granted.length > 0) {
        const mid = Math.floor(granted.length / 2);
        const older = granted.slice(0, hot ? mid : 0).map((r) => r.id);
        const newer = granted.slice(hot ? mid : 0).map((r) => r.id);
        if (older.length > 0 && oldCopyId) {
          await c.query(
            `INSERT INTO file_shares (tenant_id, file_id, copy_id, file_request_id, recipient_email, granted_at)
             SELECT $1, $2, $3, r.id, r.requester_email, r.resolved_at
               FROM file_requests r WHERE r.id = ANY($4::uuid[])`,
            [tenantId, fileId, oldCopyId, older]);
        }
        if (newer.length > 0) {
          await c.query(
            `INSERT INTO file_shares (tenant_id, file_id, copy_id, file_request_id, recipient_email, granted_at)
             SELECT $1, $2, $3, r.id, r.requester_email, r.resolved_at
               FROM file_requests r WHERE r.id = ANY($4::uuid[])`,
            [tenantId, fileId, activeCopyId, newer]);
        }
      }
    }

    // One active public link per file, and one requester_allowlist row — cheap, realistic, and
    // exercised by domain/dashboard/files.ts#readFileDetail.
    await c.query(
      `INSERT INTO public_links (tenant_id, file_id, storage_account_id, external_id, link_id, url)
       SELECT $1, id, $2, 'perf-link-' || id, 'link-' || id, 'https://example.invalid/' || id
         FROM files WHERE tenant_id = $1`,
      [tenantId, storageAccountId]);
    await c.query(
      `INSERT INTO requester_allowlist (tenant_id, email) VALUES ($1, $2)`,
      [tenantId, `friend@${slug}.example`]);
  });
}

/** audit_log, interleaved across tenants by id so the id order == arrival order (see AUDIT_TOTAL). */
async function seedAuditLogInterleaved(tenants: Record<string, string>): Promise<void> {
  log(`audit_log: ${AUDIT_TOTAL} rows, interleaved across ${Object.keys(tenants).length} tenants`);
  // Weighted 10:3:3 (big:n1:n2), matching the "~100k/month for the big tenant, real neighbours
  // alongside it" scale target — a uniform 1/3 split would under-seed the tenant every other
  // measurement targets.
  const ids = [
    ...Array(10).fill(tenants['perfbig']),
    ...Array(3).fill(tenants['perfn1']),
    ...Array(3).fill(tenants['perfn2']),
  ];
  await withSystemTx(async (c) => {
    await c.query(
      `INSERT INTO audit_log (tenant_id, occurred_at, action, decision, actor_type, actor_email,
          dmarc_result, subscriber_id, broadcast_id, file_id, detail)
       SELECT
         ($4::uuid[])[1 + (g % $5)],
         now() - ((($1::int) - g) || ' seconds')::interval,
         a.action,
         (CASE WHEN g % 11 = 0 THEN 'noop' ELSE 'granted' END),
         'inbound',
         'sender' || g || '@noise.example',
         'pass',
         NULL, NULL, NULL,
         jsonb_build_object('template', (CASE WHEN a.action = 'mail.sent' THEN 'confirm_subscribe' ELSE NULL END), 'seq', g)
       FROM generate_series(1, $1) g
       CROSS JOIN LATERAL (
         SELECT ($2::text[])[1 + (g % $3)] AS action
       ) a`,
      [AUDIT_TOTAL, ALL_ACTIONS, ALL_ACTIONS.length, ids, ids.length]);

    // A BURST: the most recent 20,000 rows (the newest ids — audit_log.id is a single global
    // sequence) belong ENTIRELY to the two noisy neighbours, none to perfbig. This is what an
    // uneven interleaving actually looks like in production — one tenant quiet for a stretch
    // while others are busy — and it is the case the perfectly-regular 10:3:3 cycle above does
    // NOT exercise: a naive "scan the global id order, filter by tenant" plan has to walk past
    // all 20,000 of these before it reaches page 1 of perfbig's feed.
    const neighbourIds = [tenants['perfn1'], tenants['perfn2']];
    await c.query(
      `INSERT INTO audit_log (tenant_id, occurred_at, action, decision, actor_type, actor_email, dmarc_result)
       SELECT ($2::uuid[])[1 + (g % 2)], now() - ((20000 - g) || ' seconds')::interval,
              ($3::text[])[1 + (g % $4)], 'granted', 'inbound', 'burst' || g || '@noise.example', 'pass'
         FROM generate_series(1, $1) g`,
      [20_000, neighbourIds, ALL_ACTIONS, ALL_ACTIONS.length]);
  });
}

/** inbound_messages (per tenant, system role — DUAL class), some already past their purge TTL. */
async function seedInbound(tenantId: string, slug: string, n: number, ownerEmail: string): Promise<void> {
  await withSystemTx(async (c) => {
    await c.query(
      `INSERT INTO inbound_messages (provider_message_id, recipient, tenant_id, from_address,
          from_domain, subject, text_body, dmarc, auth_source, status, intent, received_at, purge_after)
       SELECT 'perf-' || $2 || '-' || g, 'cust-' || $2 || '+subscribe@mg.swenlly.example', $1,
              (CASE WHEN g = 1 THEN $3 ELSE 'sender' || g || '@reader.example' END),
              'reader.example', 'subject ' || g, 'body ' || g, 'pass', 'field',
              (CASE WHEN g % 50 = 0 THEN 'quarantined' WHEN g % 200 = 0 THEN 'dropped' ELSE 'processed' END)::inbound_status,
              'subscribe', now() - (g || ' seconds')::interval,
              -- ~40% already past the 14-day default TTL, to give purge_expired_raw_inbound
              -- real work to do at scale.
              (CASE WHEN g % 5 < 2 THEN now() - interval '1 day' ELSE now() + interval '13 days' END)
         FROM generate_series(1, $4) g`,
      [tenantId, slug, ownerEmail, n]);
  });
}

/** jobs — 100k terminal rows, a chunk of them 'window-*' keyed (fix round 4's forever index),
 *  plus a small live 'queued' batch so the claim query has real work to skip past. */
async function seedJobs(tenants: Record<string, string>): Promise<void> {
  log(`jobs: ${JOBS_TOTAL} terminal rows + a live queued batch`);
  const ids = Object.values(tenants);
  const kinds = ['send_mail', 'process_inbound', 'deliver_file', 'apply_delivery_event'];
  const purgeKinds = ['purge_pending_subscribers', 'purge_raw_inbound', 'purge_webhook_nonces', 'purge_outbound_sends'];
  await withSystemTx(async (c) => {
    // Ordinary terminal work: no idempotency key, tenant-attributed, done long ago.
    await c.query(
      `INSERT INTO jobs (kind, tenant_id, payload, state, run_after, attempts, created_at, updated_at, completed_at)
       SELECT ($2::text[])[1 + (g % 4)], ($3::uuid[])[1 + (g % $4)], '{}'::jsonb,
              (CASE WHEN g % 500 = 0 THEN 'dead' ELSE 'done' END)::job_state,
              now() - (g || ' seconds')::interval, 1,
              now() - (g || ' seconds')::interval, now() - (g || ' seconds')::interval,
              now() - (g || ' seconds')::interval
         FROM generate_series(1, $1) g`,
      [JOBS_TOTAL - 2000, kinds, ids, ids.length]);
    // The purge scheduler's window-keyed rows, one per (kind, window) going back ~2000 windows —
    // this is exactly what 0100_purge_window_survives_completion.sql's index keeps forever.
    await c.query(
      `INSERT INTO jobs (kind, tenant_id, payload, idempotency_key, state, run_after, attempts,
          created_at, updated_at, completed_at)
       SELECT ($1::text[])[1 + (g % 4)], NULL, '{}'::jsonb, 'window-' || g, 'done'::job_state,
              now() - (g || ' minutes')::interval, 1,
              now() - (g || ' minutes')::interval, now() - (g || ' minutes')::interval,
              now() - (g || ' minutes')::interval
         FROM generate_series(1, 2000) g`,
      [purgeKinds]);
    // A live batch: what claim() actually has to find, past 100k terminal rows.
    await c.query(
      `INSERT INTO jobs (kind, tenant_id, payload, state, run_after)
       SELECT 'send_mail', ($1::uuid[])[1 + (g % $2)], '{}'::jsonb, 'queued', now() - interval '1 second'
         FROM generate_series(1, 200) g`,
      [ids, ids.length]);
  });
}

async function seedRateCountersAndNonces(bigTenantId: string): Promise<void> {
  log(`rate_counters: ${RATE_COUNTER_ROWS} rows; webhook_nonces: ${WEBHOOK_NONCE_ROWS} rows`);
  await withSystemTx(async (c) => {
    await c.query(
      `INSERT INTO rate_counters (scope_key, window_start, count)
       SELECT 'perf-scope-' || g, now() - (g || ' minutes')::interval - interval '2 days',
              1 + (g % 30)
         FROM generate_series(1, $1) g
       ON CONFLICT DO NOTHING`,
      [RATE_COUNTER_ROWS]);
    // The hot key the 1k/s upsert benchmark hammers, already primed inside the CURRENT window.
    await c.query(
      `INSERT INTO rate_counters (scope_key, window_start, count)
       VALUES ('tenant:' || $1, date_trunc('minute', now()), 1)
       ON CONFLICT (scope_key, window_start) DO NOTHING`,
      [bigTenantId]);
    await c.query(
      `INSERT INTO webhook_nonces (token, seen_at)
       SELECT 'perf-nonce-' || g, now() - (g || ' seconds')::interval - interval '1 hour'
         FROM generate_series(1, $1) g
       ON CONFLICT DO NOTHING`,
      [WEBHOOK_NONCE_ROWS]);
  });
}

async function seedTenant(spec: Spec, storageAccountId: string): Promise<TenantIds> {
  log(`tenant ${spec.slug}: shell`);
  const { id, userId } = await seedTenantShell(spec.slug);
  log(`tenant ${spec.slug}: subscribers (${spec.active + spec.pending + spec.unsubscribed + spec.bounced})`);
  await seedSubscribers(id, spec.slug, spec);
  log(`tenant ${spec.slug}: files (${spec.files}, ${spec.fileRequests} requests)`);
  await seedFiles(id, userId, storageAccountId, spec.slug, spec);
  log(`tenant ${spec.slug}: broadcasts (${spec.broadcasts})`);
  await seedBroadcasts(id, userId, spec);
  log(`tenant ${spec.slug}: inbound_messages (${spec.inboundMessages})`);
  await seedInbound(id, spec.slug, spec.inboundMessages, `active1@${spec.slug}.example`);
  return { id, userId };
}

async function printSummary(tenants: Record<string, string>): Promise<void> {
  const big = tenants['perfbig']!;
  const rows = await withTenantTx(big, async (c) => {
    const q = async (sql: string) => (await c.query<{ n: string }>(sql)).rows[0]!.n;
    return {
      subscribers: await q(`SELECT count(*)::text AS n FROM subscribers`),
      consent_records: await q(`SELECT count(*)::text AS n FROM consent_records`),
      broadcasts: await q(`SELECT count(*)::text AS n FROM broadcasts`),
      broadcast_recipients: await q(`SELECT count(*)::text AS n FROM broadcast_recipients`),
      outbound_sends: await q(`SELECT count(*)::text AS n FROM outbound_sends`),
      files: await q(`SELECT count(*)::text AS n FROM files`),
      file_requests: await q(`SELECT count(*)::text AS n FROM file_requests`),
      file_shares: await q(`SELECT count(*)::text AS n FROM file_shares`),
      audit_log_visible: await q(`SELECT count(*)::text AS n FROM audit_log`),
    };
  });
  const globalRows = await withSystemTx(async (c) => {
    const q = async (sql: string) => (await c.query<{ n: string }>(sql)).rows[0]!.n;
    return {
      audit_log_total: await q(`SELECT count(*)::text AS n FROM audit_log`),
      inbound_messages_total: await q(`SELECT count(*)::text AS n FROM inbound_messages`),
      jobs_total: await q(`SELECT count(*)::text AS n FROM jobs`),
      jobs_queued: await q(`SELECT count(*)::text AS n FROM jobs WHERE state='queued'`),
      rate_counters_total: await q(`SELECT count(*)::text AS n FROM rate_counters`),
      webhook_nonces_total: await q(`SELECT count(*)::text AS n FROM webhook_nonces`),
    };
  });
  log('summary (tenant perfbig, RLS-scoped, plus global tables):');
  console.table({ ...rows, ...globalRows });
}

async function main(): Promise<void> {
  log(`seeding ${PERF_DB}`);
  await refuseIfAlreadySeeded();
  await setupHelpers();
  const storageAccountId = await seedStorageAccount();

  const big = await seedTenant(BIG, storageAccountId);
  const n1 = await seedTenant(NEIGHBOUR_A, storageAccountId);
  const n2 = await seedTenant(NEIGHBOUR_B, storageAccountId);
  const tenants = { perfbig: big.id, perfn1: n1.id, perfn2: n2.id };

  await seedAuditLogInterleaved(tenants);
  await seedJobs(tenants);
  await seedRateCountersAndNonces(big.id);

  log('ANALYZE');
  await withClient('swenlly_owner', async (c) => { await c.query('ANALYZE'); });

  await printSummary(tenants);
  log(`done in ${((Date.now() - t0) / 1000).toFixed(1)}s. Tenant ids: ${JSON.stringify(tenants)}`);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
