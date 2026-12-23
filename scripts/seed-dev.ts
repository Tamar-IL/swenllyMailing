/**
 * scripts/seed-dev.ts — one tenant, one owner account, and enough data for every screen.
 *
 * Architecture §8 names this file. It exists so `npm run dev` opens on a dashboard that shows
 * something, and so a real boot can be checked end to end without a live mail provider: the
 * subscriber it creates goes through the same schema invariants a real one does — PENDING first,
 * consent record, then ACTIVE — because a seed that inserts an ACTIVE row directly would be
 * refused by `subscribers_guard_status` and, worse, would prove nothing about the screens.
 *
 *   PGHOST=/tmp/pgsock PGPORT=55432 npx tsx scripts/seed-dev.ts --database swenlly
 *
 * Idempotent: run it twice and it updates rather than duplicating.
 *
 * The default below is "swenlly" — the database `scripts/db-up.sh` actually creates. It used to
 * be "swenlly_dev" (a database `db-up.sh` never creates, so the bare command failed with
 * "database swenlly_dev does not exist"; see `docs/lessons.md`) — flagged by the technical-writer
 * pass and fixed here rather than left as a documented workaround.
 */
import { createHash } from 'node:crypto';
import { createDb } from '../apps/api/src/db/pool.ts';
import { buildPorts } from '../apps/api/src/composition.ts';
import { parseConfig } from '../apps/api/src/config.ts';
import { systemClock } from '../apps/api/src/lib/clock.ts';
import { provisionTenant } from '../apps/api/src/domain/tenant/provision.ts';

const arg = (name: string, fallback: string): string => {
  const index = process.argv.indexOf(`--${name}`);
  return index >= 0 && process.argv[index + 1] ? process.argv[index + 1]! : fallback;
};

const database = arg('database', 'swenlly');
const host = process.env['PGHOST'] ?? '/tmp/pgsock';
const port = process.env['PGPORT'] ?? '55432';
const url = (role: string) =>
  `postgres://${role}@/${database}?host=${encodeURIComponent(host)}&port=${port}`;

const OWNER_EMAIL = arg('email', 'owner@example.com');
const OWNER_PASSWORD = arg('password', 'swenlly-dev-password');
const SLUG = arg('slug', 'shop');

/** 26 chars of base32, matching the schema's token CHECK. Deterministic so re-runs are stable. */
const B32 = 'abcdefghijklmnopqrstuvwxyz234567';
const token = (seed: string): string => {
  const digest = createHash('sha256').update(seed).digest();
  let out = '';
  for (let i = 0; i < 26; i++) out += B32[digest[i]! % 32];
  return out;
};

async function main(): Promise<void> {
  const db = createDb({ appUrl: url('swenlly_app'), systemUrl: url('swenlly_system') });

  // C-3: the SAME provisioning path the operator CLI (`scripts/create-tenant.ts`) uses, so the
  // dev tenant also gets its inbound route (`ensureRoute`) rather than a second, drifted-apart
  // insert. `PROVIDER_INBOUND` defaults to 'fake' here (no Mailgun env in a dev shell), which is
  // exactly right: the dev seed has never talked to a real provider and must not start now.
  const config = parseConfig({
    DATABASE_URL: url('swenlly_app'), DATABASE_SYSTEM_URL: url('swenlly_system'),
    PLATFORM_MAIL_DOMAIN: 'mg.swenlly.test',
  });
  const { inboundMail } = buildPorts({ config, clock: systemClock });
  const provisioned = await provisionTenant(db, inboundMail, {
    slug: SLUG, displayName: 'ישראל כהן', ownerEmail: OWNER_EMAIL, ownerPassword: OWNER_PASSWORD,
    platformMailDomain: config.platformMailDomain,
    rootFolderId: config.google.rootFolderId,
    webhookForwardUrl: `${config.appBaseUrl}/hooks/inbound/${config.inbound.webhookPathSecret}/mime`,
  });
  const tenantId = provisioned.tenantId;
  const userId = provisioned.userId;
  if (provisioned.route) {
    process.stdout.write(`  inbound route provisioned: ${provisioned.route.id} (${provisioned.route.pattern})\n`);
  }

  const storageAccountId = await db.withSystem(async (tx) => (await tx.query<{ id: string }>(
    `SELECT id FROM storage_accounts WHERE provider='gdrive' AND credential_ref='GOOGLE_OAUTH_REFRESH_TOKEN'`))
    .rows[0]!.id);

  await db.withTenant(tenantId, async (tx) => {
    // Two ACTIVE subscribers, created the way the pipeline creates them: born PENDING, given a
    // consent record, then transitioned. Inserting ACTIVE directly raises (AC-S1).
    for (const email of ['david@gmail.example', 'sara@walla.example']) {
      const existing = await tx.query<{ id: string }>(
        `SELECT id FROM subscribers WHERE email = $1::citext`, [email]);
      if (existing.rows[0]) continue;
      const created = await tx.query<{ id: string }>(
        `INSERT INTO subscribers (tenant_id, email, consent_mode, unsubscribe_token, pending_expires_at)
         VALUES ($1,$2::citext,'double_opt_in',$3, now() + interval '7 days') RETURNING id`,
        [tenantId, email, token(`unsub-${email}`)]);
      const subscriberId = created.rows[0]!.id;
      await tx.query(
        `INSERT INTO consent_records (tenant_id, subscriber_id, email, state, mode, requested_at,
            request_from_address, request_dmarc, request_raw_text, confirmed_at,
            confirmation_from_address, confirmation_dmarc, confirmation_raw_text, retain_until)
         VALUES ($1,$2,$3::citext,'confirmed','double_opt_in', now() - interval '2 days', $3::citext,
                 'pass','אשמח להצטרף לרשימת התפוצה. תודה!', now() - interval '2 days',
                 $3::citext,'pass','כן', now() + interval '7 years')`,
        [tenantId, subscriberId, email]);
      await tx.query(`UPDATE subscribers SET status='ACTIVE' WHERE id=$1`, [subscriberId]);
      await tx.query(
        `INSERT INTO audit_log (tenant_id, action, decision, actor_type, actor_email, dmarc_result,
            subscriber_id, occurred_at)
         VALUES ($1,'subscribe.requested','accepted','inbound',$2::citext,'pass',$3, now() - interval '2 days'),
                ($1,'subscribe.confirmed','accepted','inbound',$2::citext,'pass',$3, now() - interval '2 days')`,
        [tenantId, email, subscriberId]);
    }

    // One PENDING, so the TTL countdown and the AC-S4 tile have something to show.
    await tx.query(
      `INSERT INTO subscribers (tenant_id, email, consent_mode, unsubscribe_token, pending_expires_at)
       VALUES ($1,'moshe@gmail.example','double_opt_in',$2, now() + interval '4 days')
       ON CONFLICT (tenant_id, email) DO NOTHING`,
      [tenantId, token('unsub-moshe')]);

    // A file with both receiving paths, so the two-button block renders complete.
    const file = await tx.query<{ id: string }>(
      `INSERT INTO files (tenant_id, name, size_bytes, sha256, blob_key, created_by)
       VALUES ($1,'מערכת שעות תשפ"ז.pdf',2411724,repeat('a',64),'blob/shop/1',$2)
       ON CONFLICT DO NOTHING RETURNING id`, [tenantId, userId]);
    const fileId = file.rows[0]?.id
      ?? (await tx.query<{ id: string }>(`SELECT id FROM files LIMIT 1`)).rows[0]?.id;
    if (fileId) {
      await tx.query(
        `INSERT INTO file_request_tokens (tenant_id, file_id, token) VALUES ($1,$2,$3)
         ON CONFLICT (token) DO NOTHING`, [tenantId, fileId, token('file-1')]);
      await tx.query(
        `INSERT INTO public_links (tenant_id, file_id, storage_account_id, external_id, link_id, url)
         VALUES ($1,$2,$3,'ext-1','lnk-1','https://workdrive.example/external/9a3f7c21e8')
         ON CONFLICT DO NOTHING`, [tenantId, fileId, storageAccountId]);
    }
  });

  await db.close();
  process.stdout.write(
    `seeded ${database}: tenant ${SLUG} (${tenantId}), owner ${OWNER_EMAIL} / ${OWNER_PASSWORD}\n`);
}

await main();
