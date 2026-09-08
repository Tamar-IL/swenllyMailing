/**
 * apps/api/src/domain/tenant/settings.ts — the ONE typed accessor for `tenants.settings` (jsonb).
 *
 * `tenants` already has a column for everything the schema needs to constrain. `settings` holds
 * the free-form owner copy that no constraint can express — the welcome paragraph, the sender
 * identification line, the extra unsubscribe wording. This module is the ONLY place that names
 * the storage keys inside that jsonb blob (`STORAGE_KEY` below), so a typo becomes a compile
 * error in one file rather than a silently absent legal-duty line in a broadcast.
 *
 * QA-01 (`docs/review/24-qa.md` §1): before this fix, `domain/dashboard/settings.ts` (what
 * `PATCH /api/settings` writes) and this module (what the AC-B4/AC-B6 send gate and the real
 * broadcast footer read) named two DISJOINT key sets for the same three fields — the Settings
 * screen reported success while the send gate refused forever, because the two modules were
 * never wired to the same jsonb keys. The fix is not "make the keys agree" as a one-time patch;
 * it is "there is now exactly one module that gets to name a storage key at all." Every reader
 * and writer of `tenants.settings` — `dashboard/settings.ts`'s `parseSettings`/`patchSettings`,
 * this module's own `broadcastSettings()`, and `test/helpers/broadcast.ts`'s `configureSender`
 * (which now calls `patchSettings` instead of writing raw SQL) — goes through the functions
 * below. A second literal key set cannot reappear without editing this file.
 *
 * DEFAULTS ARE THE STRICT DIRECTION. `commercialLabel` defaults to **on** (UX §2.9 A: "Toggle,
 * on by default"), because AC-B6 makes the label a send-gate and the failure of a missing default
 * would be an unlabelled commercial message at ₪1,000 a copy. `senderIdentityLine` has NO
 * default: an absent value must fail lint rule L-10 loudly, never be papered over with the
 * tenant's display name, because "identification of the sender" is a statement the owner has to
 * have made.
 */
import type { TenantRow } from './resolveAddress.ts';

/**
 * The canonical jsonb keys `tenants.settings` is stored under. snake_case, matching every other
 * column name in this schema — the API's own request/response shape (camelCase, `TenantSettings`
 * below) is a presentation concern for `dashboard/settings.ts`'s route layer, not a storage one.
 * NOTHING outside this file may write or read one of these strings as a literal.
 */
const STORAGE_KEY = {
  senderIdentityLine: 'sender_identification',
  commercialLabel: 'advertising_label',
  unsubscribeIntro: 'unsubscribe_extra_text',
  welcomeText: 'welcome_text',
} as const;

const str = (settings: Record<string, unknown>, key: string): string => {
  const v = settings[key];
  return typeof v === 'string' ? v.trim() : '';
};

const bool = (settings: Record<string, unknown>, key: string, dflt: boolean): boolean => {
  const v = settings[key];
  return typeof v === 'boolean' ? v : dflt;
};

/** The owner-editable settings, in the shape the dashboard API speaks (UX §2.9). */
export type TenantSettingsFields = {
  /** §2.9A `פרטי הזיהוי שיופיעו בתחתית כל דיוור`. Required before a broadcast may be sent (L-10, AC-B6). */
  senderIdentityLine: string;
  /** §2.9A `סימון הודעות פרסומיות`. On by default; AC-B6 / Amendment 40. */
  commercialLabel: boolean;
  /** §2.9C — the owner's wording placed BEFORE the locked unsubscribe core. */
  unsubscribeIntro: string;
  /** §4.2's `{ownerWelcomeText}`, capped by the dashboard route's own validation. */
  welcomeText: string | null;
};

const DEFAULTS: TenantSettingsFields = {
  senderIdentityLine: '', commercialLabel: true, unsubscribeIntro: '', welcomeText: null,
};

/** Read every owner-editable field out of a tenant's raw `settings` jsonb. */
export function parseTenantSettings(raw: Record<string, unknown> | null | undefined): TenantSettingsFields {
  const s = raw ?? {};
  return {
    senderIdentityLine: str(s, STORAGE_KEY.senderIdentityLine),
    commercialLabel: bool(s, STORAGE_KEY.commercialLabel, DEFAULTS.commercialLabel),
    unsubscribeIntro: str(s, STORAGE_KEY.unsubscribeIntro),
    welcomeText: typeof s[STORAGE_KEY.welcomeText] === 'string' ? (s[STORAGE_KEY.welcomeText] as string) : null,
  };
}

/**
 * Build the jsonb MERGE patch (`settings || $patch`) for a set of field edits. The ONLY function
 * allowed to construct that object — `dashboard/settings.ts`'s `patchSettings` calls this rather
 * than building its own literal, so the write path and the two read paths above/below can never
 * drift apart again.
 */
export function tenantSettingsPatch(patch: Partial<TenantSettingsFields>): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  if (patch.senderIdentityLine !== undefined) out[STORAGE_KEY.senderIdentityLine] = patch.senderIdentityLine;
  if (patch.commercialLabel !== undefined) out[STORAGE_KEY.commercialLabel] = patch.commercialLabel;
  if (patch.unsubscribeIntro !== undefined) out[STORAGE_KEY.unsubscribeIntro] = patch.unsubscribeIntro;
  if (patch.welcomeText !== undefined) out[STORAGE_KEY.welcomeText] = patch.welcomeText;
  return out;
}

/** What the AC-B4/AC-B6 send gate and the real broadcast footer (`compose.ts`) actually read. */
export type BroadcastSettings = {
  /** AC-B6 / UX §2.9 A. Required; empty fails L-10. */
  senderIdentification: string;
  /** AC-B6 / UX §2.9 A: "סימון הודעות פרסומיות", on by default. */
  advertisingLabel: boolean;
  /** UX §2.9 C: wording the owner may add AROUND the locked unsubscribe core, never instead of it. */
  unsubscribeExtraText: string | null;
};

export function broadcastSettings(tenant: TenantRow): BroadcastSettings {
  const fields = parseTenantSettings(tenant.settings);
  return {
    senderIdentification: fields.senderIdentityLine,
    advertisingLabel: fields.commercialLabel,
    unsubscribeExtraText: fields.unsubscribeIntro === '' ? null : fields.unsubscribeIntro.slice(0, 400),
  };
}
