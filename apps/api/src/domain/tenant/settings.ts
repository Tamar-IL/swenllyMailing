/**
 * apps/api/src/domain/tenant/settings.ts — the typed reader for `tenants.settings` (jsonb).
 *
 * `tenants` already has a column for everything the schema needs to constrain. `settings` holds
 * the free-form owner copy that no constraint can express — the welcome paragraph, the sender
 * identification line, the extra unsubscribe wording. This module is the only place that names
 * those keys, so a typo becomes a compile error in one file rather than a silently absent
 * legal-duty line in a broadcast.
 *
 * DEFAULTS ARE THE STRICT DIRECTION. `advertising_label` defaults to **on** (UX §2.9 A: "Toggle,
 * on by default"), because AC-B6 makes the label a send-gate and the failure of a missing default
 * would be an unlabelled commercial message at ₪1,000 a copy. `sender_identification` has NO
 * default: an absent value must fail lint rule L-10 loudly, never be papered over with the
 * tenant's display name, because "identification of the sender" is a statement the owner has to
 * have made.
 */
import type { TenantRow } from './resolveAddress.ts';

const str = (settings: Record<string, unknown>, key: string): string => {
  const v = settings[key];
  return typeof v === 'string' ? v.trim() : '';
};

const bool = (settings: Record<string, unknown>, key: string, dflt: boolean): boolean => {
  const v = settings[key];
  return typeof v === 'boolean' ? v : dflt;
};

export type BroadcastSettings = {
  /** AC-B6 / UX §2.9 A: "פרטי הזיהוי שיופיעו בתחתית כל דיוור". Required; empty fails L-10. */
  senderIdentification: string;
  /** AC-B6 / UX §2.9 A: "סימון הודעות פרסומיות", on by default. */
  advertisingLabel: boolean;
  /** UX §2.9 C: wording the owner may add AROUND the locked unsubscribe core, never instead of it. */
  unsubscribeExtraText: string | null;
};

export function broadcastSettings(tenant: TenantRow): BroadcastSettings {
  const s = tenant.settings ?? {};
  const extra = str(s, 'unsubscribe_extra_text');
  return {
    senderIdentification: str(s, 'sender_identification'),
    advertisingLabel: bool(s, 'advertising_label', true),
    unsubscribeExtraText: extra === '' ? null : extra.slice(0, 400),
  };
}
