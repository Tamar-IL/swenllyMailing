/**
 * apps/api/src/domain/tenant/senderIdentity.ts — who a message is from (architecture §11).
 *
 * | class          | From                                        | Reply-To                        |
 * |----------------|---------------------------------------------|---------------------------------|
 * | broadcast      | "<owner name>" <broadcast@platform>          | the OWNER's email (locked)      |
 * | system mail    | "<owner name>" <no-reply@platform>           | a MACHINE address (decision A2) |
 *
 * Decision A2 is the load-bearing one: the locked "Reply-To = owner" rule governs marketing
 * broadcasts. System mail must reply to a machine address, because a "כן" that lands in the
 * owner's own mailbox cannot activate anybody — under the literal reading AC-S2 is not
 * implementable at all.
 *
 * Own-domain sending (A12) is a SEAM: `tenants.sending_domain` is read here and nothing else in
 * the MVP provisions it. That is deliberate, not an oversight.
 */
import type { TenantRow } from './resolveAddress.ts';

/**
 * Where a reply to a system message should land. UX §4.0 rule 9: "Reply-To is the address that
 * makes the reply do the right thing" — a machine address for anything whose reply is a COMMAND
 * ("כן", "הצטרפות", "שוב"), and the owner's own mailbox for a message whose reply is a
 * conversation (the welcome).
 */
export type MachineReplyTo =
  | { kind: 'confirm'; token: string }
  | { kind: 'file'; token: string }
  | { kind: 'unsub'; token: string }
  | { kind: 'prefs'; token: string | null }
  | { kind: 'bare' }
  | { kind: 'owner' };

export type SenderIdentity = { fromName: string; fromAddress: string; replyTo: string };

/** The canonical inbound address for a tenant + slot. `+` is the minted form (§11, A13). */
export function inboundAddress(
  slug: string, platformDomain: string, slot: MachineReplyTo,
): string {
  const suffix =
    slot.kind === 'bare' || slot.kind === 'owner' ? '' :
    slot.kind === 'confirm' ? `+confirm-${slot.token}` :
    slot.kind === 'file' ? `+file-${slot.token}` :
    slot.kind === 'prefs' ? (slot.token === null ? '+prefs' : `+prefs-${slot.token}`) :
    `+unsub-${slot.token}`;
  return `cust-${slug}${suffix}@${platformDomain}`;
}

/**
 * System / transactional mail: confirmation, welcome, clarification, unsubscribe ack, file
 * delivery. `From` carries the owner's NAME so the recipient recognises it; `Reply-To` is the
 * machine address that makes the reply do the right thing.
 */
export function systemSender(
  tenant: TenantRow, platformDomain: string, replyTo: MachineReplyTo,
): SenderIdentity {
  return {
    fromName: tenant.displayName,
    fromAddress: `no-reply@${platformDomain}`,
    replyTo: replyTo.kind === 'owner'
      ? tenant.ownerEmail
      : inboundAddress(tenant.slug, platformDomain, replyTo),
  };
}

/**
 * Marketing broadcasts. `Reply-To` is the owner's own email — the locked decision, unchanged.
 * The unsubscribe path a recipient can actually use is the `+unsub-<token>@` address printed in
 * the footer (F1), not this header.
 */
export function broadcastSender(tenant: TenantRow, platformDomain: string): SenderIdentity {
  const sendingDomain = tenant.sendingDomain?.trim() ? tenant.sendingDomain.trim() : platformDomain;
  return {
    fromName: tenant.displayName,
    fromAddress: `broadcast@${sendingDomain}`,
    replyTo: tenant.ownerEmail,
  };
}
