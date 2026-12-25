/**
 * apps/api/src/domain/broadcast/copy.ts — "duplicate" and "send to whoever did not get it".
 *
 * Both make a DRAFT and nothing else: the owner reviews and sends it like any other. The second is our honest form of
 * the "resend to non-openers" button other systems have. We cannot know who read a message, and say so; we do know who
 * it was never sent to (joined later, was over the day's limit when it was cancelled), and that is who this reaches.
 */
import type { Tx } from '../../db/pool.ts';
import { canonicalJson } from '../../lib/reviewDigest.ts';
import { audit } from '../audit/log.ts';
import { DesignRefused, withoutGone } from '../design/service.ts';
import { createGroup, listGroups } from '../groups/service.ts';
import { setRule, type GroupRule } from '../groups/rules.ts';
import { stripAdvertisingLabel } from '../templates/templatesPure.ts';
import type { TenantRow } from '../tenant/resolveAddress.ts';
import type { AudienceInput } from './audience.ts';
import { createDraft, findBroadcast, type BroadcastRow } from './compose.ts';

export type CopyInput = { tenant: TenantRow; userId: string; broadcastId: string; platformMailDomain: string; at: Date };
/** `Name (2)`: the next free number, so two copies of one mailing can be told apart. Only a named mailing has one to number. */
async function nextName(tx: Tx, tenantId: string, name: string): Promise<string> {
  const stem = name.replace(/ \(\d{1,3}\)$/, '');
  const taken = new Set((await tx.query<{ n: string }>(
    `SELECT internal_name AS n FROM broadcasts WHERE tenant_id = $1 AND internal_name IS NOT NULL AND starts_with(internal_name, $2)`, [tenantId, [...stem].slice(0, 94).join('')])).rows.map((r) => r.n));
  for (let i = 2; i < 1000; i++) { const n = `${[...stem].slice(0, 94).join('')} (${i})`; if (!taken.has(n)) return n; }
  return name;
}

export type CopyOutcome = { broadcast: BroadcastRow; droppedFiles: number; droppedConditions: number };

/** The words and the design of a message in a new draft, and nothing else of it: no name, no numbers, no approval. */
export async function copyContent(tx: Tx, input: Omit<CopyInput, 'broadcastId' | 'at'>, src: BroadcastRow, audience: AudienceInput | null): Promise<CopyOutcome> {
  // A picture or a group that is gone is caught when the block is finished, so what was begun is copied as it is.
  const make = (design: unknown): Promise<BroadcastRow> => createDraft(tx, {
    tenant: input.tenant, subject: src.subject, bodyText: src.bodyText, bodyHtml: src.bodyHtml, createdBy: input.userId,
    platformMailDomain: input.platformMailDomain, design, unfinished: src.unfinished, subjectB: src.subjectB, ...(audience ? { audience } : {}),
  });
  try { return { broadcast: await make(src.design), droppedFiles: 0, droppedConditions: 0 }; }
  catch (err) {
    // The file was removed since, or a group is gone: copy the rest and say what was left out.
    if (!(err instanceof DesignRefused) || src.design === null) throw err;
    const reusable = await withoutGone(tx, input.tenant, input.platformMailDomain, src.design);
    if (reusable.design === null) throw err;
    return { broadcast: await make(reusable.design), droppedFiles: reusable.droppedFiles, droppedConditions: reusable.droppedConditions };
  }
}

async function copyDraft(tx: Tx, input: CopyInput, src: BroadcastRow, audience: AudienceInput | null): Promise<CopyOutcome> {
  const out = await copyContent(tx, input, src, audience);
  if (src.internalName !== null || src.folderId !== null) {
    const name = src.internalName === null ? null : await nextName(tx, input.tenant.id, src.internalName);
    await tx.query(`UPDATE broadcasts SET internal_name = $3, folder_id = $4 WHERE tenant_id = $1 AND id = $2`, [input.tenant.id, out.broadcast.id, name, src.folderId]);
    out.broadcast = { ...out.broadcast, internalName: name, folderId: src.folderId };
  }
  await audit(tx, { tenantId: input.tenant.id, action: 'broadcast.duplicated', decision: 'accepted', actorType: 'user', actorUserId: input.userId,
    broadcastId: out.broadcast.id, at: input.at, detail: { from: src.id, missedOnly: audience?.kind === 'group' } });
  return out;
}

export async function duplicateBroadcast(tx: Tx, input: CopyInput): Promise<CopyOutcome | null> {
  const src = await findBroadcast(tx, input.tenant.id, input.broadcastId);
  return src ? copyDraft(tx, input, src, null) : null;
}

export async function resendToMissed(
  tx: Tx, input: CopyInput & { reservedNames: readonly string[] },
): Promise<(CopyOutcome & { groupId: string }) | null | 'not_sent'> {
  const src = await findBroadcast(tx, input.tenant.id, input.broadcastId);
  if (!src) return null;
  if (src.automationId !== null || src.isSelfTest || !['sent', 'cancelled'].includes(src.status)) return 'not_sent';

  // "Did not get it" among the people it was meant for: a message to one group is not resent to the whole list.
  const rule: GroupRule = { match: 'all', conditions: [
    { kind: 'broadcast', op: 'not_received', broadcastId: src.id },
    ...(src.audienceKind === 'group' && src.audienceGroupId ? [{ kind: 'group', op: 'in', groupId: src.audienceGroupId } as const] : []),
  ] };
  const existing = (await listGroups(tx, input.tenant.id)).find((g) => g.rule !== null && canonicalJson(g.rule) === canonicalJson(rule));
  let groupId = existing?.id;
  if (!groupId) {
    const base = [...`לא קיבלו: ${stripAdvertisingLabel(src.subject)}`].slice(0, 34).join('').trim();
    const taken = new Set((await listGroups(tx, input.tenant.id, { includeArchived: true })).map((g) => g.name));
    let name = base;
    for (let i = 2; taken.has(name) && i < 100; i++) name = `${base} (${i})`;
    groupId = (await createGroup(tx, { tenantId: input.tenant.id, userId: input.userId, name, reserved: input.reservedNames, at: input.at })).id;
    await setRule(tx, { tenantId: input.tenant.id, userId: input.userId, groupId, rule, at: input.at,
      ...(src.audienceGroupId ? { smartOk: src.audienceGroupId } : {}) });
  }
  return { ...(await copyDraft(tx, input, src, { kind: 'group', groupId })), groupId };
}
