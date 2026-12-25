/**
 * apps/api/src/domain/dashboard/settings.ts — UX §2.9, and the two things it is NOT allowed to do.
 *
 * **Not allowed #1 — consent mode (decision D8).** §2.9B designs a radio group that switches a
 * customer to single opt-in. D8 overrules it: for the MVP that change is SUPPORT-ASSISTED, not
 * self-serve, because a one-click path to the largest liability in the product (₪1,000 per
 * message) does not need to exist in month one. The mode is still recorded and displayed, which
 * is all AC-S6 actually requires ("the active mode is recorded per customer and shown in the
 * dashboard"). This is not enforced by politeness: `tenants_guard_consent_mode` (migration 0002)
 * raises `42501` for `swenlly_app`, so even a bug in this file cannot weaken a customer's
 * consent mode. `readSettings` returns `consentModeEditable: false` so the UI can render the
 * current mode and a support note instead of a dead control.
 *
 * **Not allowed #2 — an unverified reply-to.** §2.9A requires an emailed code before
 * `tenants.owner_email` moves. `requestReplyToChange` stores the PROPOSED address and mails a
 * code to it; only `confirmReplyToChange` writes the tenant row. A typo can therefore fail to
 * verify, but it can never silently point every recipient reply at a stranger's mailbox.
 *
 * The unsubscribe wording (§2.9C) has the same shape of guarantee, reached differently: rather
 * than storing the owner's full text and validating that they did not delete the mandatory core,
 * only the wording AROUND the core is stored at all. There is nothing to validate because there
 * is nothing to remove — `UNSUBSCRIBE_CORE` is a constant the renderer always emits.
 *
 * QA-01 (`docs/review/24-qa.md` §1): the storage keys behind every field below are now named in
 * exactly one place, `domain/tenant/settings.ts` — this module reads them with `parseTenantSettings`
 * and writes them with `tenantSettingsPatch`, the SAME two functions the AC-B4/AC-B6 send gate
 * and the real broadcast footer read through `broadcastSettings()`. This file no longer contains
 * a second, independent list of jsonb key names.
 *
 * D9 (2026-09-10, backend): the daily digest is now BUILT (`domain/digest/*`, `jobs/handlers/digest.ts`).
 * `SettingsView` used to carry a literal `notificationsAvailable: false` here so the screen could
 * say "designed, not built" instead of showing a dead toggle (visual §4.1). That flag is gone —
 * `settings.digestEnabled` / `settings.digestHourLocal` (both flow through automatically: they
 * are just two more `TenantSettingsFields`) are now a REAL toggle, read and written exactly like
 * `commercialLabel` above. A stale `false` literal here would now be an honest-sounding lie.
 */
import type { Tx } from '../../db/pool.ts';
import type { Queue } from '../../jobs/queue.ts';
import { audit } from '../audit/log.ts';
import { codeHash, digestsMatch, isCodeShaped, mintCode } from '../../lib/secrets.ts';
import { identityOf, sameIdentity } from '../tenant/approvedIdentity.ts';
import { findTenantById } from '../tenant/resolveAddress.ts';
import { isTimezone, parseTenantSettings, tenantSettingsPatch, type TenantSettingsFields } from '../tenant/settings.ts';

/** Owner-editable settings, all inside `tenants.settings` (jsonb). Absent keys use the defaults. */
export type TenantSettings = TenantSettingsFields;

export const WELCOME_TEXT_MAX = 400;
export const SENDER_IDENTITY_MAX = 200;
export const UNSUBSCRIBE_INTRO_MAX = 300;

/**
 * The mandatory core of the footer's removal instruction (§4.8). It is a constant, not a
 * default: the owner never receives it as editable text, so it cannot be reworded away.
 * `{unsubscribeAddress}` is filled per recipient by the broadcast renderer (F1: the token is
 * per-recipient, so an unsubscribe needs no matching and cannot be ambiguous).
 */
export const UNSUBSCRIBE_CORE = [
  'להסרה מהרשימה, שלחו מייל ריק לכתובת:',
  '{unsubscribeAddress}',
  'ההסרה מיידית ואוטומטית. אין צורך לכתוב דבר בגוף ההודעה.',
].join('\n');

/** Kept as the route's own entry point (rather than importing `parseTenantSettings` directly
 * everywhere) so this module still reads as the owner of "what the Settings screen shows" —
 * it just no longer owns the storage keys behind it. */
export const parseSettings = parseTenantSettings;

export type SettingsView = {
  tenant: {
    id: string; slug: string; displayName: string; ownerEmail: string;
    consentMode: 'double_opt_in' | 'single_opt_in';
    unknownRequesterPolicy: 'confirm' | 'allow';
  };
  settings: TenantSettings;
  /** D8. Always false in the MVP; the UI renders the current mode plus the support note. */
  consentModeEditable: false;
  /** The unsubscribe core, sent to the client so the preview shows the real footer. */
  unsubscribeCore: string;
  /** §2.9E — the tenant's inbound addresses, each with its one-line purpose. */
  addresses: { kind: 'subscribe' | 'bare'; address: string }[];
  /** A live §2.9A reply-to challenge, if one is outstanding. Never carries the code. */
  pendingReplyTo: { proposed: string; expiresAt: string } | null;
};

type TenantRow = {
  id: string; slug: string; display_name: string; owner_email: string;
  consent_mode: string; unknown_requester_policy: string; settings: Record<string, unknown>;
};

export async function readSettings(
  tx: Tx, tenantId: string, platformMailDomain: string, now: Date,
): Promise<SettingsView | null> {
  const r = await tx.query<TenantRow>(
    `SELECT id, slug::text AS slug, display_name, owner_email::text AS owner_email,
            consent_mode::text AS consent_mode,
            unknown_requester_policy::text AS unknown_requester_policy, settings
       FROM tenants WHERE id = $1`, [tenantId]);
  const t = r.rows[0];
  if (!t) return null;

  const pending = await tx.query<{ proposed_value: string; expires_at: Date }>(
    `SELECT proposed_value::text AS proposed_value, expires_at FROM contact_verifications
      WHERE purpose = 'reply_to' AND used_at IS NULL AND expires_at > $1 LIMIT 1`, [now]);

  return {
    tenant: {
      id: t.id, slug: t.slug, displayName: t.display_name, ownerEmail: t.owner_email,
      consentMode: t.consent_mode as SettingsView['tenant']['consentMode'],
      unknownRequesterPolicy: t.unknown_requester_policy as SettingsView['tenant']['unknownRequesterPolicy'],
    },
    settings: parseSettings(t.settings),
    consentModeEditable: false,
    unsubscribeCore: UNSUBSCRIBE_CORE,
    addresses: [
      { kind: 'subscribe', address: `cust-${t.slug}+subscribe@${platformMailDomain}` },
      { kind: 'bare', address: `cust-${t.slug}@${platformMailDomain}` },
    ],
    pendingReplyTo: pending.rows[0]
      ? { proposed: pending.rows[0].proposed_value, expiresAt: pending.rows[0].expires_at.toISOString() }
      : null,
  };
}

export type SettingsPatch = Partial<{
  displayName: string;
  senderIdentityLine: string;
  commercialLabel: boolean;
  unsubscribeIntro: string;
  welcomeText: string | null;
  /** D9: on by default (`domain/tenant/settings.ts`'s `DEFAULTS`) — the F5 hedge, off only by an
   *  explicit owner choice. */
  digestEnabled: boolean;
  /** D9: Asia/Jerusalem local hour, 0-23. */
  digestHourLocal: number;
  website: string; address: string; phone: string; contactPerson: string; timezone: string;
  notifyDone: boolean; notifyNewSubscribers: boolean; notifyImport: boolean; notifyTrouble: boolean;
  askReason: boolean;
}>;
export const TEXT_FIELDS = ['website', 'address', 'phone', 'contactPerson', 'timezone'] as const;
export const SWITCHES = ['notifyDone', 'notifyNewSubscribers', 'notifyImport', 'notifyTrouble', 'askReason'] as const;
const TEXT_MAX = { website: 200, address: 200, phone: 40, contactPerson: 120, timezone: 60 } as const;

/** One printed line: the footer's name and identity lines cannot grow extra lines that look like part of the locked text. */
export const oneLine = (v: string): string => v.replace(/[\u0000-\u001f\u007f\u0085\u2028\u2029\s]+/g, ' ').trim();

/** A message the owner approved, that is still waiting or on its way, and that carries the sender details of that moment. */
export type ApprovedMessage = { id: string; subject: string; kind: 'broadcast' | 'automation'; scheduledAt: string | null };
export type PatchResult = { ok: true; settings: SettingsView } | { ok: false; errors: string[] } | { ok: false; messages: ApprovedMessage[] };

async function approvedMessages(tx: Tx, tenantId: string): Promise<ApprovedMessage[]> {
  const r = await tx.query<{ id: string; subject: string; automation: string | null; scheduled_at: Date | null }>(
    `SELECT b.id, b.subject, a.name::text AS automation, b.scheduled_at FROM broadcasts b
       LEFT JOIN automations a ON a.tenant_id = b.tenant_id AND a.id = b.automation_id
      WHERE b.tenant_id = $1 AND b.status IN ('scheduled', 'sending') AND NOT b.is_self_test ORDER BY b.scheduled_at NULLS LAST, b.id FOR UPDATE OF b`, [tenantId]);
  return r.rows.map((x) => ({ id: x.id, subject: x.subject, kind: x.automation === null ? 'broadcast' : 'automation', scheduledAt: x.scheduled_at?.toISOString() ?? null }));
}

/**
 * Apply the permitted edits. Validation is length-and-shape only; the WORDING is the owner's.
 *
 * `displayName` is the name every recipient sees in `From`, so it is trimmed and required to be
 * non-empty — the `tenants.display_name` CHECK would reject a blank one anyway, and a constraint
 * violation surfacing as a 500 would be a worse experience than a field error.
 */
export async function patchSettings(
  tx: Tx,
  input: { tenantId: string; patch: SettingsPatch; actorUserId: string; actorEmail: string;
    /** The owner's answer when approved messages carry the old sender details: they keep them, or take the new ones. */
    approvedMessages?: 'keep' | 'update' },
  platformMailDomain: string, now: Date,
): Promise<PatchResult> {
  const errors: string[] = [];
  const patch = input.patch;

  if (patch.displayName !== undefined && oneLine(patch.displayName) === '') {
    errors.push('displayName: must not be empty');
  }
  if (patch.displayName !== undefined && patch.displayName.trim().length > 120) {
    errors.push('displayName: at most 120 characters');
  }
  if (patch.senderIdentityLine !== undefined && patch.senderIdentityLine.length > SENDER_IDENTITY_MAX) {
    errors.push(`senderIdentityLine: at most ${SENDER_IDENTITY_MAX} characters`);
  }
  if (patch.unsubscribeIntro !== undefined && patch.unsubscribeIntro.length > UNSUBSCRIBE_INTRO_MAX) {
    errors.push(`unsubscribeIntro: at most ${UNSUBSCRIBE_INTRO_MAX} characters`);
  }
  if (patch.welcomeText != null && patch.welcomeText.length > WELCOME_TEXT_MAX) {
    errors.push(`welcomeText: at most ${WELCOME_TEXT_MAX} characters`);
  }
  if (patch.digestHourLocal !== undefined
    && (!Number.isInteger(patch.digestHourLocal) || patch.digestHourLocal < 0 || patch.digestHourLocal > 23)) {
    errors.push('digestHourLocal: must be an integer from 0 to 23');
  }
  // A9: nothing an owner writes may introduce a link into a message we send, because a link on
  // an unwhitelisted domain does not resolve for this audience — a "click here" in the welcome
  // text would be a dead end printed in the owner's own name.
  for (const [field, value] of Object.entries({
    senderIdentityLine: patch.senderIdentityLine,
    unsubscribeIntro: patch.unsubscribeIntro,
    welcomeText: patch.welcomeText,
  })) {
    if (typeof value === 'string' && /https?:\/\//i.test(value)) {
      errors.push(`${field}: must not contain a link (decision A9)`);
    }
  }
  for (const k of TEXT_FIELDS) if ((patch[k]?.length ?? 0) > TEXT_MAX[k]) errors.push(`${k}: at most ${TEXT_MAX[k]} characters`);
  // The law's, not the owner's (0425). Said out loud, so nobody believes they turned it off.
  if (patch.commercialLabel === false) errors.push('commercialLabel: required by law, cannot be switched off');
  if (patch.timezone !== undefined && !isTimezone(patch.timezone)) errors.push('timezone: unknown time zone');
  if (errors.length > 0) return { ok: false, errors };

  const row = await findTenantById(tx, input.tenantId);
  if (!row) return { ok: false, errors: ['tenant vanished mid-update'] };
  const old = identityOf(row);
  const next = {
    name: patch.displayName === undefined ? old.name : oneLine(patch.displayName),
    line: patch.senderIdentityLine === undefined ? old.line : oneLine(patch.senderIdentityLine),
    extra: patch.unsubscribeIntro === undefined ? old.extra : patch.unsubscribeIntro.trim(),
  };
  if (!sameIdentity(old, next)) {
    // The messages are locked before the business row, the order the send and the schedule take them in.
    const affected = await approvedMessages(tx, input.tenantId);
    if (affected.length > 0) {
      if (input.approvedMessages === undefined) return { ok: false, messages: affected };
      // A message people are about to receive must say who it is from.
      if (input.approvedMessages === 'update' && next.line === '') return { ok: false, errors: ['senderIdentityLine: approved messages need one'] };
      await tx.query(
        `UPDATE broadcasts SET approved_identity = CASE WHEN $3 THEN $2::jsonb ELSE coalesce(approved_identity, $2::jsonb) END
          WHERE tenant_id = $1 AND status IN ('scheduled', 'sending', 'paused')`,
        [input.tenantId, JSON.stringify(input.approvedMessages === 'update' ? next : old), input.approvedMessages === 'update']);
      await audit(tx, {
        tenantId: input.tenantId, action: input.approvedMessages === 'update' ? 'broadcast.approved_identity_updated' : 'broadcast.approved_identity_kept',
        decision: 'accepted', actorType: 'user', actorUserId: input.actorUserId, actorEmail: input.actorEmail, at: now,
        detail: { from: old, to: next, messages: affected.map((m) => m.id) },
      });
    }
  }

  // QA-01: the fields the API accepts (camelCase, trimmed) are handed to `tenantSettingsPatch` —
  // the ONE function that knows which jsonb key each one is stored under. This file never spells
  // out a storage key again.
  const apiPatch: Partial<TenantSettingsFields> = {};
  if (patch.senderIdentityLine !== undefined) apiPatch.senderIdentityLine = next.line;
  if (patch.unsubscribeIntro !== undefined) apiPatch.unsubscribeIntro = next.extra;
  if (patch.welcomeText !== undefined) {
    apiPatch.welcomeText = patch.welcomeText === null ? null : patch.welcomeText.trim();
  }
  if (patch.digestEnabled !== undefined) apiPatch.digestEnabled = patch.digestEnabled;
  if (patch.digestHourLocal !== undefined) apiPatch.digestHourLocal = patch.digestHourLocal;
  for (const k of TEXT_FIELDS) if (patch[k] !== undefined) apiPatch[k] = oneLine(patch[k]!);
  for (const k of SWITCHES) if (patch[k] !== undefined) apiPatch[k] = patch[k]!;
  const jsonPatch = tenantSettingsPatch(apiPatch);

  await tx.query(
    `UPDATE tenants
        SET display_name = coalesce($2, display_name),
            settings = settings || $3::jsonb
      WHERE id = $1`,
    [input.tenantId, patch.displayName === undefined ? null : next.name, JSON.stringify(jsonPatch)]);

  // §2.9: "every change writes to the audit log with actor + timestamp". The VALUES are recorded
  // too — a settings change that cannot be diffed later is not an audit trail, it is a timestamp.
  // Logged under the API-facing (camelCase) field names, which is what an owner or support agent
  // reading the trail actually recognises — the storage key spelling is an implementation detail.
  await audit(tx, {
    tenantId: input.tenantId, action: 'dashboard.settings_changed', decision: 'accepted',
    actorType: 'user', actorUserId: input.actorUserId, actorEmail: input.actorEmail,
    detail: { fields: Object.keys(patch), values: { ...apiPatch, displayName: patch.displayName === undefined ? undefined : next.name } },
  });

  const view = await readSettings(tx, input.tenantId, platformMailDomain, now);
  return view ? { ok: true, settings: view } : { ok: false, errors: ['tenant vanished mid-update'] };
}

// ---------------------------------------------------------------------------------------------
// §2.9A — the reply-to address, behind an emailed code
// ---------------------------------------------------------------------------------------------

export const REPLY_TO_CODE_TTL_MINUTES = 10;
export const REPLY_TO_MAX_ATTEMPTS = 5;

export type ReplyToRequestResult =
  | { ok: true; proposed: string; expiresAt: Date }
  | { ok: false; reason: 'invalid_address' | 'unchanged' | 'address_not_an_owner' };

/** Somebody of the team who is not an owner. The business's own mail names subscribers, so it never goes to them (`team/service.ts`, `owner_address`). */
async function isTeamButNoOwner(tx: Tx, tenantId: string, email: string): Promise<boolean> {
  const r = await tx.query(
    `SELECT 1 FROM tenant_members m JOIN users u ON u.id = m.user_id
      WHERE m.tenant_id = $1 AND m.role <> 'owner' AND address_key(u.email::text) = address_key($2) LIMIT 1`, [tenantId, email]);
  return (r.rowCount ?? 0) > 0;
}

/**
 * Start a reply-to change. Mails the code to the PROPOSED address — that is the whole control.
 * Replaces any outstanding challenge (the partial unique index makes that structural), so the
 * guessable space is exactly one code wide.
 */
export async function requestReplyToChange(
  tx: Tx, queue: Queue,
  input: {
    tenantId: string; tenantName: string; currentEmail: string; proposed: string;
    actorUserId: string; actorEmail: string; at: Date;
  },
): Promise<ReplyToRequestResult> {
  const proposed = input.proposed.trim().toLowerCase();
  // Deliberately loose: the authoritative test of an address is whether a code mailed to it comes
  // back, and a stricter regex here would reject valid addresses this market actually uses.
  if (!/^[^\s@]+@[^\s@.]+\.[^\s@]+$/.test(proposed)) return { ok: false, reason: 'invalid_address' };
  if (proposed === input.currentEmail.trim().toLowerCase()) return { ok: false, reason: 'unchanged' };
  if (await isTeamButNoOwner(tx, input.tenantId, proposed)) return { ok: false, reason: 'address_not_an_owner' };

  await tx.query(
    `UPDATE contact_verifications SET used_at = $2
      WHERE tenant_id = $1 AND purpose = 'reply_to' AND used_at IS NULL`,
    [input.tenantId, input.at]);

  const code = mintCode();
  const expiresAt = new Date(input.at.getTime() + REPLY_TO_CODE_TTL_MINUTES * 60_000);
  await tx.query(
    `INSERT INTO contact_verifications (tenant_id, purpose, proposed_value, code_hash, requested_by, expires_at)
     VALUES ($1,'reply_to',$2::citext,$3,$4,$5)`,
    [input.tenantId, proposed, codeHash(code), input.actorUserId, expiresAt]);

  await queue.enqueue(tx, {
    kind: 'send_dashboard_mail',
    tenantId: input.tenantId,
    payload: {
      templateId: 'reply_to_verification_code', to: proposed, at: input.at.toISOString(),
      code, tenantId: input.tenantId, tenantName: input.tenantName,
    },
    // Two attempts, not six: a code that arrives twenty minutes late has already expired, and
    // retrying it only mails a stranger a second time.
    maxAttempts: 2,
  });

  await audit(tx, {
    tenantId: input.tenantId, action: 'dashboard.reply_to_verification_requested', decision: 'accepted',
    actorType: 'user', actorUserId: input.actorUserId, actorEmail: input.actorEmail,
    detail: { proposed },
  });

  return { ok: true, proposed, expiresAt };
}

export type ReplyToConfirmResult =
  | { ok: true; ownerEmail: string }
  | { ok: false; reason: 'invalid_code' | 'no_pending_change' | 'address_not_an_owner' };

export async function confirmReplyToChange(
  tx: Tx,
  input: { tenantId: string; code: string; actorUserId: string; actorEmail: string; at: Date },
): Promise<ReplyToConfirmResult> {
  if (!isCodeShaped(input.code)) return { ok: false, reason: 'invalid_code' };

  const r = await tx.query<{ id: string; proposed_value: string; code_hash: string; attempts: number }>(
    `SELECT id, proposed_value::text AS proposed_value, code_hash, attempts
       FROM contact_verifications
      WHERE tenant_id = $1 AND purpose = 'reply_to' AND used_at IS NULL AND expires_at > $2`,
    [input.tenantId, input.at]);
  const row = r.rows[0];
  if (!row) return { ok: false, reason: 'no_pending_change' };

  if (row.attempts >= REPLY_TO_MAX_ATTEMPTS) {
    await tx.query(`UPDATE contact_verifications SET used_at = $2 WHERE id = $1`, [row.id, input.at]);
    return { ok: false, reason: 'invalid_code' };
  }
  if (!digestsMatch(codeHash(input.code), row.code_hash)) {
    await tx.query(`UPDATE contact_verifications SET attempts = attempts + 1 WHERE id = $1`, [row.id]);
    return { ok: false, reason: 'invalid_code' };
  }

  // Asked again under the lock every change of the team takes: their role may have been made smaller since the code was sent.
  await tx.query(`SELECT 1 FROM tenants WHERE id = $1 FOR NO KEY UPDATE`, [input.tenantId]);
  if (await isTeamButNoOwner(tx, input.tenantId, row.proposed_value)) return { ok: false, reason: 'address_not_an_owner' };
  await tx.query(`UPDATE contact_verifications SET used_at = $2 WHERE id = $1`, [row.id, input.at]);
  await tx.query(`UPDATE tenants SET owner_email = $2::citext WHERE id = $1`,
    [input.tenantId, row.proposed_value]);
  await audit(tx, {
    tenantId: input.tenantId, action: 'dashboard.reply_to_verified', decision: 'granted',
    actorType: 'user', actorUserId: input.actorUserId, actorEmail: input.actorEmail,
    detail: { ownerEmail: row.proposed_value },
  });

  return { ok: true, ownerEmail: row.proposed_value };
}
