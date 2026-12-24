/**
 * Whether a waiting mail may leave NOW: asked by every job that hands mail to the provider, at the moment it does, so no
 * way of queueing it can go round the answer. Two questions: is this business still allowed to send it, and is it a
 * Shabbat or festival mail that has to wait. Which PEOPLE may be written to is the other rule, under this one:
 * `domain/broadcast/sendable.ts`. Nothing here repeats it.
 */
import type { Db, Tx } from '../../db/pool.ts';
import { loadAccount } from '../billing/account.ts';
import { SENDING_STATES, type BillingState } from '../billing/lifecycle.ts';
import { restUntil } from '../../lib/restTimes.ts';
import type { TemplateId } from './templates.ts';
import { CODE_TEMPLATE_IDS, type DashboardTemplateId } from './dashboardMail.ts';

/**
 * removal = it acknowledges that somebody left. answer = it answers what a person just did. outreach = it writes to
 * somebody first. notice = it tells the owner about their business. code = a security code somebody asked for.
 */
export type MailKind = 'removal' | 'answer' | 'refusal' | 'outreach' | 'notice' | 'code';

const TEMPLATE_KINDS: Record<TemplateId, MailKind> = {
  unsubscribe_ack: 'removal',
  subscribe_confirmation: 'answer', form_confirmation: 'answer', welcome: 'answer', subscribe_already_active: 'answer',
  confirm_clarification: 'answer', file_delivery_attachment: 'answer', file_delivery_private_share: 'answer',
  file_request_confirm: 'answer', form_already_member: 'answer',
  preference_menu: 'answer', preference_help: 'answer', preference_confirm: 'answer',
  file_request_rejected: 'refusal',
  import_invite: 'outreach',
  owner_digest: 'notice',
};

export const kindOfTemplate = (id: TemplateId): MailKind => TEMPLATE_KINDS[id];
export const kindOfDashboard = (id: DashboardTemplateId): MailKind => (CODE_TEMPLATE_IDS.includes(id) ? 'code' : 'notice');

export type Standing = { active: boolean; ownerActive: boolean; billing: BillingState | null };

/** Is the business active, and is there an active owner: the one reading of it, for mail jobs and mailings alike. */
export async function businessStanding(tx: Tx, tenantId: string): Promise<{ active: boolean; ownerActive: boolean }> {
  const r = (await tx.query<{ active: boolean; owner: boolean }>(
    `SELECT status = 'active' AS active,
            EXISTS (SELECT 1 FROM tenant_members m JOIN users u ON u.id = m.user_id
                     WHERE m.tenant_id = tenants.id AND m.role = 'owner' AND u.status = 'active') AS owner
       FROM tenants WHERE id = $1`, [tenantId])).rows[0];
  return { active: r?.active ?? false, ownerActive: r?.owner ?? false };
}

export async function readStanding(db: Db, tenantId: string, billingEnabled: boolean): Promise<Standing> {
  return db.withTenant(tenantId, async (tx) => ({
    ...await businessStanding(tx, tenantId),
    billing: billingEnabled ? (await loadAccount(tx, tenantId))?.state ?? null : null,
  }));
}

/** Why this mail must not be sent at all, or `null`. */
export function refusalFor(s: Standing, kind: MailKind): 'business_inactive' | 'billing_lapsed' | 'owner_inactive' | null {
  if (kind === 'removal') return null;                                  // acknowledging that somebody left is always allowed
  if (!s.active) return 'business_inactive';
  const lapsed = s.billing !== null && !SENDING_STATES.includes(s.billing);
  if (kind === 'outreach') return lapsed ? 'billing_lapsed' : s.ownerActive ? null : 'owner_inactive';
  // Billing PRD §5.2: suspended and expired accounts still answer; a closed (canceled) one only says no.
  if (kind === 'answer' && s.billing === 'canceled') return 'billing_lapsed';
  return null;
}

/** When a mail nobody asked for may leave, if not now: it waits through Shabbat and festivals like a mailing. */
export function heldForRest(kind: MailKind, restPause: boolean, at: Date): Date | null {
  return restPause && (kind === 'outreach' || kind === 'notice') ? restUntil(at) : null;
}
