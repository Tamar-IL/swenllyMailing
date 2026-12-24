/**
 * apps/api/test/helpers/broadcast.ts — Phase 4's test surface.
 *
 * Three rules these helpers obey, and they are the reason the acceptance tests below are worth
 * anything:
 *
 *   1. **A subscriber becomes ACTIVE the way a real one does** — an inbound `+subscribe@` message
 *      through the real webhook, then a real `כן` reply. No test ever writes `status='ACTIVE'`,
 *      because a seeded ACTIVE row would skip the consent record that AC-S4 is checked against
 *      and the test would prove nothing.
 *   2. **A delivery event arrives as BYTES on the real webhook**, signed with the real shared
 *      token and parsed by the real Brevo parser. Nothing about the event path is stubbed.
 *   3. **A tenant's settings are configured through the real `patchSettings` accessor** — never
 *      raw SQL. QA-01 (`docs/review/24-qa.md` §1) is exactly what happens when this rule is
 *      broken: the old `configureSender` wrote `sender_identification`/`advertising_label`
 *      directly over SQL, which meant the entire acceptance suite proved the send gate works
 *      once those keys are present, while nothing proved the ONE real way to set them — the
 *      dashboard's `PATCH /api/settings` — ever produced those keys at all. Going through
 *      `patchSettings` (the same function the route calls) means this fixture cannot drift from
 *      the product again: if the route's storage keys ever change, this helper changes with it
 *      automatically, and if it doesn't, `patchSettings` itself fails loudly.
 */
import assert from 'node:assert/strict';
import type { Db } from '../../src/db/pool.ts';
import type { Queue } from '../../src/jobs/queue.ts';
import type { DeliveryEvent } from '../../src/ports/types.ts';
import { findTenantById, type TenantRow } from '../../src/domain/tenant/resolveAddress.ts';
import {
  createDraft, gateError, scheduleSend, type BroadcastRow, type ComposeConfig,
} from '../../src/domain/broadcast/compose.ts';
import { patchSettings, type TenantSettings } from '../../src/domain/dashboard/settings.ts';
import type { TestApp, TestTenant } from './app.ts';
import { TEST_MAIL_DOMAIN } from './app.ts';
import { deliverInbound } from './inbound.ts';

/** A fixed, non-FK'd actor id — `audit_log.actor_user_id` carries no foreign key (by design: the
 * log must outlive its subject), so a fixture is free to use a stand-in rather than requiring
 * every caller to have already created a real owner user just to configure settings. */
const FIXTURE_ACTOR_USER_ID = '00000000-0000-0000-0000-000000000000';
const FIXTURE_ACTOR_EMAIL = 'test-fixture@swenlly.test';

/**
 * Everything AC-B6 requires the owner to have configured before a broadcast may leave draft —
 * set through the REAL `patchSettings` accessor (the same one `PATCH /api/settings` calls), so
 * this fixture is provably exercising the product's own write path rather than a shortcut around
 * it. `overrides` takes the same camelCase shape the API request body does.
 */
export async function configureSender(
  db: Db, tenantId: string, overrides: Partial<TenantSettings> = {},
): Promise<void> {
  // `withTenant`, not `withSystem` — exactly the role `ctx.tenant(...)` runs `PATCH /api/settings`
  // under in the real route. `patchSettings` reads `contact_verifications` (a tenant-scoped
  // table `swenlly_system` holds no grant on at all, by design — AC-D2), so this fixture has to
  // use the same session role the product does, not merely the same function.
  const result = await db.withTenant(tenantId, (tx) => patchSettings(tx, {
    tenantId,
    patch: {
      senderIdentityLine: 'חנות אור בע"מ · 03-1234567',
      commercialLabel: true,
      ...overrides,
    },
    approvedMessages: 'update',   // some fixtures hold a message that is already on its way
    actorUserId: FIXTURE_ACTOR_USER_ID, actorEmail: FIXTURE_ACTOR_EMAIL,
  }, TEST_MAIL_DOMAIN, new Date()));
  // P2-4a: the send job refuses a tenant with no ACTIVE owner. Provisioning always creates one; a fixture that
  // never signed anyone in gets a fixture owner here, unless the test already made (or disabled) its own.
  await db.withSystem(async (tx) => {
    const has = await tx.query(`SELECT 1 FROM tenant_members WHERE tenant_id = $1 AND role = 'owner'`, [tenantId]);
    if ((has.rowCount ?? 0) > 0) return;
    const u = await tx.query<{ id: string }>(
      `INSERT INTO users (email, password_hash, display_name) VALUES ($1::citext, 'fixture', 'fixture owner') RETURNING id`,
      [`fixture-owner-${tenantId}@fixture.example`]);
    await tx.query(`INSERT INTO tenant_members (tenant_id, user_id, role) VALUES ($1,$2,'owner')`, [tenantId, u.rows[0]!.id]);
  });
  assert.ok(result.ok,
    `configureSender: patchSettings rejected the fixture's own settings: ${
      result.ok ? '' : JSON.stringify(result)}`);
}

export const tenantRow = (db: Db, tenantId: string): Promise<TenantRow> =>
  db.withSystem(async (tx) => {
    const t = await findTenantById(tx, tenantId);
    assert.ok(t, `tenant ${tenantId} must exist`);
    return t;
  });

/** The real Flow A: request → confirmation → "כן" → ACTIVE, with a real consent record behind it. */
export async function subscribeAndConfirm(
  t: TestApp, tenant: TestTenant, email: string, seq = email,
): Promise<string> {
  await deliverInbound(t, {
    to: tenant.address('+subscribe'), from: email, body: 'הצטרפות', messageId: `<sub-${seq}>`,
  });
  const token = await t.db.withTenant(tenant.id, async (tx) => (await tx.query<{ confirm_token: string }>(
    `SELECT confirm_token FROM subscribers WHERE email=$1::citext`, [email])).rows[0]?.confirm_token);
  assert.ok(token, `no confirm token minted for ${email}`);
  await deliverInbound(t, {
    to: tenant.address(`+confirm-${token}`), from: email, body: 'כן', messageId: `<cnf-${seq}>`,
  });
  const id = await t.db.withTenant(tenant.id, async (tx) => (await tx.query<{ id: string; status: string }>(
    `SELECT id, status::text AS status FROM subscribers WHERE email=$1::citext`, [email])).rows[0]);
  assert.equal(id?.status, 'ACTIVE', `${email} should be ACTIVE after replying כן`);
  return id!.id;
}

export type ComposeOptions = {
  subject?: string;
  bodyText?: string;
  bodyHtml?: string | null;
  isSelfTest?: boolean;
  /** A group's id, or everyone said out loud (needed once there are groups to choose); without either, nothing is chosen. */
  audienceGroupId?: string;
  everyone?: boolean;
  acknowledgeWarnings?: boolean;
  attachmentBytes?: readonly number[];
  /** Skip the 60-second cancel window, for tests that are not about the window. */
  immediate?: boolean;
};

export const DEFAULT_BODY =
  'שלום,\n\nהשבוע פתחנו את החנות בשעות חדשות: ראשון עד חמישי, 9:00 עד 19:00.\nנשמח לראותכם.';

/**
 * Compose a draft and put it through the real send gate. Returns the broadcast row and the
 * instant the first message may leave (`now + the cancel window`, unless `immediate`).
 *
 * A refusal is thrown, exactly as the HTTP layer will throw it — but only AFTER the transaction
 * that recorded the refusal has committed, which is the whole point of `scheduleSend` returning
 * a result rather than throwing from inside.
 */
export async function composeBroadcast(
  t: TestApp, tenantId: string, options: ComposeOptions = {},
): Promise<{ broadcast: BroadcastRow; sendAt: Date }> {
  const tenant = await tenantRow(t.db, tenantId);
  const config: ComposeConfig = t.app.compose;
  const queue: Queue = t.app.queue;

  const outcome = await t.db.withTenant(tenantId, async (tx) => {
    const draft = await createDraft(tx, {
      tenant,
      subject: options.subject ?? 'שעות פתיחה חדשות',
      bodyText: options.bodyText ?? DEFAULT_BODY,
      bodyHtml: options.bodyHtml ?? null,
      isSelfTest: options.isSelfTest ?? false,
      ...(options.audienceGroupId ? { audience: { kind: 'group' as const, groupId: options.audienceGroupId } } : options.everyone ? { audience: { kind: 'all' as const, groupId: null } } : {}),
    });
    if (options.acknowledgeWarnings) {
      // The composer's acknowledgement checkbox is of a SPECIFIC finding set, so it has to follow
      // a lint rather than precede one — which is what the real UI does too.
      const { runLint, acknowledgeWarnings } = await import('../../src/domain/broadcast/compose.ts');
      await runLint(tx, tenant, draft, config, t.clock.now(), options.attachmentBytes ?? []);
      await acknowledgeWarnings(tx, tenantId, draft.id, draft.contentDigest, t.clock.now());
    }
    return scheduleSend(tx, queue, {
      tenant, broadcastId: draft.id, contentDigest: draft.contentDigest, at: t.clock.now(), config,
      attachmentBytes: options.attachmentBytes ?? [],
      immediate: options.immediate ?? true,
    });
  });
  if (!outcome.ok) throw gateError(outcome);
  return { broadcast: outcome.broadcast, sendAt: outcome.sendAt };
}

/** POST delivery events the way Brevo would: real bytes, real token header, real route. */
export async function postDeliveryEvents(
  t: TestApp, events: readonly DeliveryEvent[], opts: { token?: string; path?: string } = {},
): Promise<{ statusCode: number; body: unknown }> {
  const payload = t.outbound.encodeEvents(events);
  const res = await t.app.http.inject({
    method: 'POST',
    url: opts.path ?? t.app.deliveryWebhookPath,
    headers: {
      'content-type': 'application/json',
      'x-brevo-token': opts.token ?? t.outbound.webhookToken,
    },
    payload,
  });
  let body: unknown = res.body;
  try { body = JSON.parse(res.body); } catch { /* a non-JSON body is fine for the assertions */ }
  return { statusCode: res.statusCode, body };
}

/** POST the events the fake queued for what has been sent so far, then run the pipeline. */
export async function flushDeliveryEvents(t: TestApp): Promise<number> {
  const events = t.outbound.drainEvents();
  if (events.length === 0) return 0;
  await postDeliveryEvents(t, events);
  await t.app.worker.drain();
  return events.length;
}

// ---------------------------------------------------------------------------------------------
// Read helpers. Every one goes through withTenant(), so RLS is in the path exactly as it is for
// a real dashboard request.
// ---------------------------------------------------------------------------------------------

export type RecipientRow = {
  id: string; email: string; status: string; skipReason: string | null;
  providerMessageId: string | null; subscriberIsActive: boolean; sendAttempts: number;
};

export const broadcastRecipients = (db: Db, tenantId: string, broadcastId?: string): Promise<RecipientRow[]> =>
  db.withTenant(tenantId, async (tx) => {
    const r = await tx.query<{
      id: string; email: string; status: string; skip_reason: string | null;
      provider_message_id: string | null; subscriber_is_active: boolean; send_attempts: number;
    }>(
      `SELECT id, email::text AS email, status::text AS status, skip_reason, provider_message_id,
              subscriber_is_active, send_attempts
         FROM broadcast_recipients
        WHERE ($1::uuid IS NULL OR broadcast_id = $1::uuid)
        ORDER BY queued_at, email`, [broadcastId ?? null]);
    return r.rows.map((row) => ({
      id: row.id, email: row.email, status: row.status, skipReason: row.skip_reason,
      providerMessageId: row.provider_message_id, subscriberIsActive: row.subscriber_is_active,
      sendAttempts: row.send_attempts,
    }));
  });

export type OutboundSendRow = {
  email: string; messageClass: string; broadcastId: string | null;
  consentRecordId: string | null; providerMessageId: string; templateId: string | null;
};

export const outboundSends = (db: Db, tenantId: string): Promise<OutboundSendRow[]> =>
  db.withTenant(tenantId, async (tx) => {
    const r = await tx.query<{
      email: string; message_class: string; broadcast_id: string | null;
      consent_record_id: string | null; provider_message_id: string; template_id: string | null;
    }>(
      `SELECT email::text AS email, message_class::text AS message_class, broadcast_id,
              consent_record_id, provider_message_id, template_id
         FROM outbound_sends ORDER BY sent_at, email`);
    return r.rows.map((row) => ({
      email: row.email, messageClass: row.message_class, broadcastId: row.broadcast_id,
      consentRecordId: row.consent_record_id, providerMessageId: row.provider_message_id,
      templateId: row.template_id,
    }));
  });

export type SuppressionRow = { email: string; reason: string; permanent: boolean; expiresAt: Date | null };

export const suppressions = (db: Db, tenantId: string): Promise<SuppressionRow[]> =>
  db.withTenant(tenantId, async (tx) => {
    const r = await tx.query<{ email: string; reason: string; permanent: boolean; expires_at: Date | null }>(
      `SELECT email::text AS email, reason::text AS reason, permanent, expires_at
         FROM suppressions ORDER BY created_at, email`);
    return r.rows.map((row) => ({
      email: row.email, reason: row.reason, permanent: row.permanent, expiresAt: row.expires_at,
    }));
  });

export const deliveryEvents = (db: Db, tenantId: string): Promise<{ type: string; email: string }[]> =>
  db.withTenant(tenantId, async (tx) => {
    const r = await tx.query<{ event_type: string; email: string }>(
      `SELECT event_type::text AS event_type, email::text AS email
         FROM delivery_events ORDER BY received_at, email`);
    return r.rows.map((row) => ({ type: row.event_type, email: row.email }));
  });

export const broadcastById = (db: Db, tenantId: string, id: string) =>
  db.withTenant(tenantId, async (tx) => {
    const { findBroadcast } = await import('../../src/domain/broadcast/compose.ts');
    return findBroadcast(tx, tenantId, id);
  });
