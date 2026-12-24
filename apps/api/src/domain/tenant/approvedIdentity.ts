/**
 * apps/api/src/domain/tenant/approvedIdentity.ts — who a message says it is from, once an owner has approved it.
 *
 * The "from" name, the identity line and the owner's own footer wording live on the business, and a message is built when it is
 * sent. So changing them would change every message that was already approved and is still waiting. The rule:
 *
 *   - before approval, the details are part of the review digest: a change between looking and approving is refused (409);
 *   - at approval, a copy is stored on the message (`broadcasts.approved_identity`) and the send job uses the copy;
 *   - when the owner later changes the details while approved messages wait, they are told which ones and must say whether
 *     those keep the approved details or take the new ones (`dashboard/settings.ts`). Nothing is decided silently.
 *
 * The reply address is the exception and stays live. It moves only after a code sent to the new mailbox comes back, and the old
 * mailbox may be dead: a person who answers "remove me" must reach somebody. The screen says so.
 */
import type { TenantRow } from './resolveAddress.ts';
import { IDENTITY_SQL, parseTenantSettings, tenantSettingsPatch } from './settings.ts';

export type ApprovedIdentity = { name: string; line: string; extra: string };

/** The live details of the row's own business, as a subselect for a query on `broadcasts`. */
export const LIVE_IDENTITY_SQL = `(SELECT jsonb_build_object('name', t.display_name, ${IDENTITY_SQL})
  FROM tenants t WHERE t.id = broadcasts.tenant_id)`;

export function identityOf(tenant: TenantRow): ApprovedIdentity {
  const s = parseTenantSettings(tenant.settings);
  return { name: tenant.displayName, line: s.senderIdentityLine, extra: s.unsubscribeIntro };
}

export const sameIdentity = (a: ApprovedIdentity, b: ApprovedIdentity): boolean => a.name === b.name && a.line === b.line && a.extra === b.extra;

/** The business as this message was approved with. `null` (approved before copies were kept) = as it is now. */
export function withApprovedIdentity(tenant: TenantRow, approved: ApprovedIdentity | null): TenantRow {
  if (approved === null) return tenant;
  return { ...tenant, displayName: approved.name, settings: { ...tenant.settings, ...tenantSettingsPatch({ senderIdentityLine: approved.line, unsubscribeIntro: approved.extra }) } };
}
