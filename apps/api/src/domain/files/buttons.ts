/**
 * apps/api/src/domain/files/buttons.ts — the two-button block (UX flows §3.1, AC-F1).
 *
 * THE WIRE TEXT IS THE SPEC. `docs/design/11-ux-flows.md §3.1` prints the canonical block
 * character for character and `test/acceptance/AC-F1.two-buttons.test.ts` asserts equality
 * against that literal. It is not paraphrased or "improved" here.
 *
 * The five rules of §3.1, and where each one lives:
 *
 *   1. **The link is printed in full, as visible text.** Never `[לחצו כאן]`. If the filter
 *      rewrites or strips an anchor, a human-readable URL survives and can be typed (L-04).
 *   2. (CHANGED 2026-12-24: the block now tells the reader to WRITE to the request address. A broadcast's Reply-To is the
 *      owner's own mailbox, so "reply and the file will be sent" was a promise nobody kept.) Was: **"השיבו להודעה הזו"** — Reply is the one control
 *      that exists in every client and needs no domain. The caller sets the message's `Reply-To`
 *      to the `+file-<token>@` address when a broadcast carries exactly one file block.
 *   3. **The request address is printed as text as well as being a `mailto:`.** A `mailto:` may
 *      be stripped or unclickable; the address itself is always usable.
 *   4. **Audience labels describe the person's situation, never the technology.** There is no
 *      string "Zoho", "Drive" or "public link" anywhere in this file, and there cannot be: the
 *      URL arrives as a `DeliveryResult` from the lane registry (ADV3, and the designer's own
 *      note to the backend engineer in §3.3).
 *   5. **Order is fixed:** filtered-internet first, email-only second. Both always present.
 *
 * THE KILL-SWITCH BEHAVIOUR (architecture §3.0, the test that flips the switch): with the
 * public-link lane disabled, the first bullet degrades to the attachment lane where the file
 * fits, and to an honest "not available right now" line where it does not. No 500, no dangling
 * link, and the email-only path — which does not depend on that lane at all — is untouched.
 */
import type { DeliveryResult, FileRecord, LaneId, TenantLaneSettings } from '../delivery/lane.ts';
import { AUDIENCE_LABEL, type LaneRegistry } from '../delivery/lanes.ts';
import { inboundAddress } from '../tenant/senderIdentity.ts';

const RULE = '──────────────────────────────';

export type FileBlock = {
  /** The literal `text/plain` form — the real message (UX §4.0 rule 1). */
  text: string;
  /** The HTML part: the same content with a horizontal rule and bold labels, nothing else. */
  html: string;
  /** The `+file-<token>@` address, printed AND used as the mailto target. */
  requestAddress: string;
  mailtoHref: string;
  /** The lane that backs the filtered-internet line, or `null` when that line is unavailable. */
  filteredLane: LaneId | null;
  filteredHref: string | null;
  /** Every lane result the block was built from, for the audit row and the dashboard. */
  results: DeliveryResult[];
};

export type BlockInput = {
  file: FileRecord;
  tenantSlug: string;
  platformMailDomain: string;
  requestToken: string;
  tenant: TenantLaneSettings;
};

/** UX §2.6 prints `(2.4 MB)`; the unit is decimal MB, which is what a file manager shows. */
export function formatFileSize(bytes: number): string {
  if (bytes < 1000) return `${bytes} B`;
  if (bytes < 1_000_000) return `${Math.round(bytes / 1000)} KB`;
  const mb = bytes / 1_000_000;
  return `${mb < 10 ? mb.toFixed(1) : Math.round(mb)} MB`;
}

const escapeHtml = (s: string): string =>
  s.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;').replaceAll('"', '&quot;');

/**
 * Build the block. Asks the registry for the filtered-internet line and never learns which
 * provider answered.
 */
export async function buildFileBlock(registry: LaneRegistry, input: BlockInput): Promise<FileBlock> {
  const { file, tenant } = input;
  const requestAddress = inboundAddress(input.tenantSlug, input.platformMailDomain, {
    kind: 'file', token: input.requestToken,
  });
  const results: DeliveryResult[] = [];

  let filteredHref: string | null = null;
  let filteredLane: LaneId | null = null;
  let filteredLines: string[];

  const choice = registry.chooseForBroadcast(file, tenant);
  const prepared = choice ? await choice.lane.prepare(file, tenant) : null;

  if (choice?.lane.id === 'public-link' && prepared?.ok && prepared.value.laneId === 'public-link') {
    filteredLane = 'public-link';
    filteredHref = prepared.value.url;
    results.push({
      kind: 'link', renderAs: 'button', laneId: 'public-link',
      label: AUDIENCE_LABEL['filtered-internet'], href: prepared.value.url,
    });
    filteredLines = [`▪ ${AUDIENCE_LABEL['filtered-internet']}:`, `  ${prepared.value.url}`];
  } else if (choice?.lane.id === 'attachment' && prepared?.ok && prepared.value.laneId === 'attachment') {
    // ADV3 degradation, half one: the file fits, so it rides along with the message itself and
    // nobody needs a link at all. The audience label is unchanged, because it names the PERSON.
    filteredLane = 'attachment';
    results.push({
      kind: 'attachment', renderAs: 'attachment', laneId: 'attachment', blob: prepared.value.blob,
    });
    filteredLines = [
      `▪ ${AUDIENCE_LABEL['filtered-internet']}:`,
      '  הקובץ מצורף להודעה הזו.',
    ];
  } else {
    // ADV3 degradation, half two: an honest unavailable state. No dangling link, no 500, and the
    // email-only path below still works — which is why the block is "self-healing across
    // audiences" (UX §3.2).
    filteredLines = [
      `▪ ${AUDIENCE_LABEL['filtered-internet']}:`,
      '  אין כרגע קישור זמין לקובץ הזה.',
      '  אפשר לקבל אותו במייל בדרך שמתוארת למטה.',
    ];
  }

  results.push({
    kind: 'mailto', renderAs: 'button', laneId: 'request-address',
    label: AUDIENCE_LABEL['email-only'], href: `mailto:${requestAddress}`,
  });

  const text = [
    RULE,
    `הקובץ: ${file.name} (${formatFileSize(file.sizeBytes)})`,
    '',
    ...filteredLines,
    '',
    `▪ ${AUDIENCE_LABEL['email-only']}:`,
    '  שלחו מייל ריק לכתובת הזו, והקובץ יישלח אליכם:',
    `  ${requestAddress}`,
    RULE,
  ].join('\n');

  return {
    text,
    html: toHtml(text, requestAddress, filteredHref),
    requestAddress,
    mailtoHref: `mailto:${requestAddress}`,
    filteredLane,
    filteredHref,
    results,
  };
}

/**
 * The HTML part adds a horizontal rule and bold labels — and nothing else (UX §3.1). No anchor
 * styling, no buttons, no background colour: a real button is an image or a styled link and both
 * die in the filter. The URL and the address stay visible as text even inside their anchors, so
 * stripping the markup loses nothing.
 */
function toHtml(text: string, requestAddress: string, filteredHref: string | null): string {
  const body = text
    .split('\n')
    .filter((line) => line !== RULE)
    .map((line) => {
      if (line.trim() === '') return '<br>';
      const label = line.match(/^▪ (.+):$/);
      if (label) return `<div>▪ <strong>${escapeHtml(label[1]!)}</strong>:</div>`;
      if (filteredHref && line.trim() === filteredHref) {
        return `<div><a href="${escapeHtml(filteredHref)}">${escapeHtml(filteredHref)}</a></div>`;
      }
      if (line.trim() === requestAddress) {
        return `<div><a href="mailto:${escapeHtml(requestAddress)}">${escapeHtml(requestAddress)}</a></div>`;
      }
      return `<div>${escapeHtml(line)}</div>`;
    })
    .join('\n');
  return `<hr>\n${body}\n<hr>`;
}
