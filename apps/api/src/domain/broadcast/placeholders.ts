/**
 * apps/api/src/domain/broadcast/placeholders.ts — resolving a broadcast's `{{swenlly:file:...}}`
 * placeholders at SEND time (architecture §3.0, decision ADV3).
 *
 * THE BUG THIS FILE FIXES. `buildFileBlock` (`domain/files/buttons.ts`) already resolves a file's
 * lane at the moment the owner ADDS it to a broadcast, and `docs/design/11-ux-flows.md`'s own
 * generated block stores only the URL substring as a placeholder — see
 * `test/integration/lint-file-block.test.ts`'s `storedBody`. That is correct for the LINT (it
 * needs to see the shape the resolver will produce) but it was never wired to the SEND path:
 * `domain/broadcast/send.ts`'s `buildBroadcastMessage` rendered `broadcast.bodyText` /
 * `bodyHtml` as stored, so a stored placeholder reached a recipient as the literal
 * `{{swenlly:file:<uuid>:lane:public-link}}` text. This module is what `sendBroadcast.ts` calls,
 * once per send-window batch, to turn the stored body back into the two-button block a recipient
 * actually sees — using the LANE REGISTRY, at THIS moment, so a kill switch flipped between
 * compose time and a multi-day paced send (decision F6) is honoured on every later batch.
 *
 * THE ADV3 RULE, restated for this call site: a disabled or unavailable lane resolves to the
 * "no Button A" text `buildFileBlock` itself renders for the same case — never to a raw URL
 * (there is not one to fall back to) and never to the literal placeholder (a resolver that gives
 * up must never leave `{{swenlly:...}}` in front of a recipient; see `resolveLanePlaceholders`'s
 * own docstring on exactly this failure mode).
 */
import type { Tx } from '../../db/pool.ts';
import type { BlobStorePort, OutboundAttachment } from '../../ports/types.ts';
import type { TenantLaneSettings } from '../delivery/lane.ts';
import type { LaneRegistry } from '../delivery/lanes.ts';
import { findFileById } from '../../db/repositories/files.ts';
import { findLanePlaceholders, resolveLanePlaceholders } from '../delivery/placeholder.ts';

/** UX §3.1's own wording for "this lane has nothing to offer right now" — `buildFileBlock`'s third branch. */
const UNAVAILABLE_TEXT =
  'אין כרגע קישור זמין לקובץ הזה.\n  אפשר לקבל אותו במייל בדרך שמתוארת למטה.';

/** `buildFileBlock`'s attachment-degradation line, verbatim (UX §3.1 / AC-F1's kill-switch test). */
const ATTACHED_TEXT = 'הקובץ מצורף להודעה הזו.';

export type ResolvedBroadcastBody = {
  bodyText: string;
  bodyHtml: string | null;
  /** Populated only when a placeholder degraded to the attachment lane (ADV3). */
  attachments: OutboundAttachment[];
  /** What each file's line says right now: what a designed message renders its file blocks from. */
  files: ReadonlyMap<string, string>;
  /** The same attachments by file: a file block shown to one group must not ride along to everybody else. */
  attachmentByFile: ReadonlyMap<string, OutboundAttachment>;
};

export type ResolvePlaceholdersDeps = {
  registry: LaneRegistry;
  blobStore: BlobStorePort;
};

/**
 * Resolve every lane placeholder in a broadcast's stored body against the registry's CURRENT
 * state. One DB round trip and at most one lane `prepare()` per distinct file referenced — a
 * broadcast that mentions the same file twice (subject and body, or text and HTML parts) does
 * not re-resolve it twice, and never disagrees with itself about what that file's line says.
 */
export async function resolveBroadcastPlaceholders(
  tx: Tx, tenantId: string, tenant: TenantLaneSettings, deps: ResolvePlaceholdersDeps,
  bodyText: string, bodyHtml: string | null,
): Promise<ResolvedBroadcastBody> {
  const found = [
    ...findLanePlaceholders(bodyText),
    ...(bodyHtml ? findLanePlaceholders(bodyHtml) : []),
  ];
  if (found.length === 0) return { bodyText, bodyHtml, attachments: [], files: new Map(), attachmentByFile: new Map() };

  const attachmentByFile = new Map<string, OutboundAttachment>();
  // raw placeholder text -> its replacement. Resolved once per UNIQUE (fileId) even when the same
  // file is referenced more than once, since `chooseForBroadcast` is a pure function of the file
  // and the tenant's current settings and would only ever answer the same way twice.
  const replacementByFileId = new Map<string, string>();
  const replacementByRaw = new Map<string, string>();

  for (const p of found) {
    if (replacementByRaw.has(p.raw)) continue;
    const cached = replacementByFileId.get(p.fileId);
    if (cached !== undefined) {
      replacementByRaw.set(p.raw, cached);
      continue;
    }
    const replacement = await resolveOne(tx, tenantId, tenant, deps, p.fileId, attachmentByFile);
    replacementByFileId.set(p.fileId, replacement);
    replacementByRaw.set(p.raw, replacement);
  }

  // A resolver that cannot answer for a RAW token it did not see (should not happen — every raw
  // token found above was resolved) leaves it in place rather than dropping it silently; that is
  // `resolveLanePlaceholders`'s own contract. Every token this function found DOES have an entry,
  // so in practice no placeholder ever survives this call.
  const resolve = (p: { raw: string }): string | null => replacementByRaw.get(p.raw) ?? null;

  return {
    bodyText: resolveLanePlaceholders(bodyText, resolve),
    bodyHtml: bodyHtml ? resolveLanePlaceholders(bodyHtml, resolve) : null,
    attachments: [...attachmentByFile.values()], files: replacementByFileId, attachmentByFile,
  };
}

async function resolveOne(
  tx: Tx, tenantId: string, tenant: TenantLaneSettings, deps: ResolvePlaceholdersDeps,
  fileId: string, attachments: Map<string, OutboundAttachment>,
): Promise<string> {
  const file = await findFileById(tx, tenantId, fileId);
  if (!file || file.status !== 'active') return UNAVAILABLE_TEXT;

  // The SAME policy `buildFileBlock` applies at compose time (`chooseForBroadcast`): prefer the
  // public link, degrade to the attachment lane where the file fits, and to the honest
  // "unavailable" text where nothing can carry it. Applying it again here — now, not at compose
  // time — is the whole point: it is what makes a kill switch flipped mid-broadcast take effect
  // on the very next batch instead of on the next time someone happens to edit the draft.
  const choice = deps.registry.chooseForBroadcast(file, tenant);
  if (!choice) return UNAVAILABLE_TEXT;

  const prepared = await choice.lane.prepare(file, tenant);
  if (!prepared.ok) return UNAVAILABLE_TEXT;

  if (choice.lane.id === 'public-link' && prepared.value.laneId === 'public-link') {
    return prepared.value.url;
  }
  if (choice.lane.id === 'attachment' && prepared.value.laneId === 'attachment') {
    const content = await deps.blobStore.get({ key: prepared.value.blob.key });
    attachments.set(fileId, {
      filename: file.name,
      contentType: file.contentType ?? 'application/octet-stream',
      content,
    });
    return ATTACHED_TEXT;
  }
  return UNAVAILABLE_TEXT;
}
