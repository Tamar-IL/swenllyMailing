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
  /** D9 — the daily digest (`domain/digest/*`). `digest_hour_local` is a LOCAL Asia/Jerusalem
   *  hour (0-23), never a UTC one: the whole point of the setting is "what time does the owner
   *  want this in their own morning", and that is a wall-clock hour, not an offset. */
  digestEnabled: 'digest_enabled',
  digestHourLocal: 'digest_hour_local',
  /** Business details (0382 wave). Facts about the business; only `senderIdentityLine` is ever printed in a footer. */
  website: 'website',
  address: 'address',
  phone: 'phone',
  contactPerson: 'contact_person',
  /** The clock the owner works by: the digest hour, and every time shown in the dashboard. Evidence stays on Israel time. */
  timezone: 'timezone',
  /** Which mails the owner gets. Paused, failed and security mails have no key here: they cannot be turned off. */
  notifyDone: 'notify_done',
  notifyNewSubscribers: 'notify_new_subscribers',
  notifyImport: 'notify_import',
  notifyTrouble: 'notify_trouble',
  /** Ask a person who has already been removed for a one-word reason. */
  askReason: 'ask_unsubscribe_reason',
} as const;

/** The two identity fields as `jsonb_build_object` arguments over `tenants t` (`approvedIdentity.ts`), trimmed like `str()`. */
export const IDENTITY_SQL = `'line', btrim(coalesce(t.settings ->> '${STORAGE_KEY.senderIdentityLine}', '')), 'extra', btrim(coalesce(t.settings ->> '${STORAGE_KEY.unsubscribeIntro}', ''))`;

const str = (settings: Record<string, unknown>, key: string): string => {
  const v = settings[key];
  return typeof v === 'string' ? v.trim() : '';
};

const bool = (settings: Record<string, unknown>, key: string, dflt: boolean): boolean => {
  const v = settings[key];
  return typeof v === 'boolean' ? v : dflt;
};

/** An integer in `[min, max]`, or `dflt` for anything else — a malformed or out-of-range stored
 *  value must never become an invalid hour (`new Date` with hour 37 does not throw, it rolls
 *  over silently), so this is a clamp-to-default, not a clamp-to-range. */
const intInRange = (settings: Record<string, unknown>, key: string, dflt: number, min: number, max: number): number => {
  const v = settings[key];
  return typeof v === 'number' && Number.isInteger(v) && v >= min && v <= max ? v : dflt;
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
  /** D9 — on by default: the digest is the F5 hedge (a filtered owner who cannot open the
   *  dashboard at all), and the failure of a missing default must be "the owner keeps seeing the
   *  system work", never "the one legibility channel that survives a filtered owner is silently
   *  off". Mirrors `commercialLabel`'s "defaults are the strict direction" reasoning above. */
  digestEnabled: boolean;
  /** Asia/Jerusalem local hour, 0-23. UX §4.11's own example and PRD default: 08:00. */
  digestHourLocal: number;
  website: string;
  address: string;
  phone: string;
  contactPerson: string;
  timezone: string;
  notifyDone: boolean;
  notifyNewSubscribers: boolean;
  notifyImport: boolean;
  notifyTrouble: boolean;
  askReason: boolean;
};

export const DEFAULT_TIMEZONE = 'Asia/Jerusalem';
/** A zone this server can really compute with. */
export function isTimezone(v: unknown): v is string {
  if (typeof v !== 'string' || v === '' || v.length > 60 || !/^[A-Za-z]/.test(v)) return false;
  try { new Intl.DateTimeFormat('en-US', { timeZone: v }); return true; } catch { return false; }
}

export const DIGEST_HOUR_LOCAL_DEFAULT = 8;

const DEFAULTS: TenantSettingsFields = {
  senderIdentityLine: '', commercialLabel: true, unsubscribeIntro: '', welcomeText: null,
  digestEnabled: true, digestHourLocal: DIGEST_HOUR_LOCAL_DEFAULT,
  website: '', address: '', phone: '', contactPerson: '', timezone: DEFAULT_TIMEZONE,
  // One mail per thing the owner started is on; a mail per new person is opt-in, and so is asking people who left anything.
  notifyDone: true, notifyNewSubscribers: false, notifyImport: true, notifyTrouble: true, askReason: false,
};

/** Read every owner-editable field out of a tenant's raw `settings` jsonb. */
export function parseTenantSettings(raw: Record<string, unknown> | null | undefined): TenantSettingsFields {
  const s = raw ?? {};
  return {
    senderIdentityLine: str(s, STORAGE_KEY.senderIdentityLine),
    commercialLabel: bool(s, STORAGE_KEY.commercialLabel, DEFAULTS.commercialLabel),
    unsubscribeIntro: str(s, STORAGE_KEY.unsubscribeIntro),
    welcomeText: typeof s[STORAGE_KEY.welcomeText] === 'string' ? (s[STORAGE_KEY.welcomeText] as string) : null,
    digestEnabled: bool(s, STORAGE_KEY.digestEnabled, DEFAULTS.digestEnabled),
    digestHourLocal: intInRange(s, STORAGE_KEY.digestHourLocal, DEFAULTS.digestHourLocal, 0, 23),
    website: str(s, STORAGE_KEY.website), address: str(s, STORAGE_KEY.address), phone: str(s, STORAGE_KEY.phone),
    contactPerson: str(s, STORAGE_KEY.contactPerson),
    timezone: isTimezone(s[STORAGE_KEY.timezone]) ? s[STORAGE_KEY.timezone] as string : DEFAULT_TIMEZONE,
    notifyDone: bool(s, STORAGE_KEY.notifyDone, DEFAULTS.notifyDone),
    notifyNewSubscribers: bool(s, STORAGE_KEY.notifyNewSubscribers, DEFAULTS.notifyNewSubscribers),
    notifyImport: bool(s, STORAGE_KEY.notifyImport, DEFAULTS.notifyImport),
    notifyTrouble: bool(s, STORAGE_KEY.notifyTrouble, DEFAULTS.notifyTrouble),
    askReason: bool(s, STORAGE_KEY.askReason, DEFAULTS.askReason),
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
  for (const key of Object.keys(STORAGE_KEY) as (keyof typeof STORAGE_KEY)[]) if (patch[key] !== undefined) out[STORAGE_KEY[key]] = patch[key];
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
