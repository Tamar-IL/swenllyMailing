/**
 * apps/api/src/domain/digest/compose.ts — D9, the owner's daily digest: aggregate counts in, a
 * Hebrew-sentence mail body out.
 *
 * PURE. No `Tx`, no clock, no config — every fact this function needs arrives already computed in
 * `DigestInput` (`domain/digest/read.ts` does the I/O; `jobs/handlers/digest.ts` wires the two
 * together). That split is what makes the zero-day / busy-day / DST fixtures in
 * `test/unit/digest.test.ts` unit tests rather than database tests, and it is the same split
 * `domain/mail/templates.ts` already draws for every other message: this module produces the
 * CONTENT, `templates.ts`'s `owner_digest` renderer wraps it in the standard mail envelope
 * (`שלום {ownerName},`, the §4.0 rule-6 identity block, `wrap72`).
 *
 * SOURCE OF TRUTH (the brief's own rule, restated): every number below is either read verbatim
 * from a dashboard read function's own output (`activeTotal`/`pendingTotal` are exactly
 * `readSubscriberCounters(tx)`'s `active`/`pending` — the same view-backed counters Home's tiles
 * render, D12's `is_test` rows already excluded) or derived from the SAME feed/ledger the
 * dashboard's own Activity feed and file ledger use (`domain/digest/read.ts`). This file invents
 * no new counting rule; it only decides which of those numbers earn a sentence today.
 *
 * L1 (`docs/design/11-ux-flows.md` §5.3): named events, Hebrew sentences, never a status code and
 * never a raw row. L8: when a category has nothing to report, it is OMITTED, not printed as "0" —
 * the sample in §4.11 never shows a zero line, and a digest that dutifully printed
 * "0 בקשות לקבלת קובץ" every single quiet day would train the owner to stop reading it, which is
 * the opposite of what the F5 hedge is for. The two counters Home always renders even at zero
 * (`activeTotal`, `pendingTotal`) are the one exception, because THOSE are standing state, not an
 * event — Home's own tiles render `0` for them too (`home.ts`'s own comment: "an empty tab must
 * render `0`, never `undefined`").
 *
 * A DELIBERATE DEVIATION FROM THE LITERAL LAYOUT OF THE §4.11 SAMPLE, flagged rather than done
 * quietly (CLAUDE.md §3, "no shortcuts... name any shortcut it IS taking, and why"): the sample
 * hand-aligns each line into two columns with runs of spaces
 * (`"הצטרפו לרשימה          3"`). `docs/design/15-visual-system.md` §6.4 — written after the flows
 * doc, and specifically ABOUT how plain-text mail renders — forbids exactly this: "No ASCII art,
 * no box drawing... other than the two spaces already used for the URL/address lines... An
 * owner's mail client may proportional-font the plain part, and any alignment built from spaces
 * collapses." Column alignment in a proportional font is not aligned at all; it is a wall of
 * uneven gaps. This module renders full Hebrew sentences instead (`"הצטרפו 3 נרשמים חדשים..."`),
 * which is also more literally L1-compliant ("Hebrew sentences", not "a label and a number"). The
 * WORDING and the SET OF FACTS reported are the designer's; only the columnar typography is not
 * reproduced, on the later and more specific doc's explicit instruction.
 *
 * A SECOND DEVIATION, same reason (flagged, not silent): the sample's header reads
 * `מה קרה אתמול ({date})` — "what happened YESTERDAY" — which only names a calendar day when the
 * window is midnight-aligned. D9's actual window is `digest.hourLocal` (owner-configurable,
 * default 08:00 Asia/Jerusalem, `domain/tenant/settings.ts`) to the same hour one day later, so
 * for the (expected, default) common case it usually IS "yesterday morning to this morning" but
 * is not guaranteed to line up with the calendar day boundary at all — an owner who sets the hour
 * to 23:00 gets a window that is not "yesterday" in the calendar sense. The header below states
 * the window as what it actually is ("the last 24 hours, up to HH:MM") rather than asserting a
 * calendar day that may be wrong.
 */
import { RLM } from '../../lib/hebrew.ts';
import { wrap72 } from '../mail/templates.ts';
import type { Lang } from '../../i18n/lang.ts';
import { composeDigestEn } from './compose.en.ts';

export type DigestBroadcastOutcome = {
  subject: string;
  /** Recipients the ESP confirmed delivery to — L6's `נמסרו`, never "sent"/"attempted". */
  delivered: number;
  /** The send's own denominator (`paced.total` in `dashboard/broadcasts.ts`): the materialised
   *  recipient list, not today's live subscriber count. */
  total: number;
  bounced: number;
  complained: number;
};

/** R20-6: said in the owner's own digest, in plain Hebrew and without internals — their sending is
 *  paused until we have looked at the list; nothing is lost and nothing needs their action tonight. */
const OUTBOUND_PAUSED_LINE =
  'הדיוורים שלכם הושהו זמנית לבדיקה, בגלל סימון כדואר זבל או הודעות שחזרו (הפרטים במייל ששלחנו אז). '
  + 'אישורים והצטרפויות ממשיכים כרגיל. צוות Swenlly יחדש את השליחה אחרי הבדיקה.';

/** Everything `composeDigest` needs, already computed — see `domain/digest/read.ts`. */
export type DigestInput = {
  /** ISO instants. Rendered by the caller (`templates.ts`), not reparsed here — this module reads
   *  only `windowEnd`'s wall-clock hour/date, via the two pre-formatted strings below. */
  windowEndDate: string; // Hebrew-locale numeric date, e.g. "10/09/2026" (lib/hebrew.ts's format)
  windowEndTime: string; // "08:00"
  /** `readSubscriberCounters(tx)`'s own numbers — current totals, D12's `is_test` already excluded. */
  activeTotal: number;
  pendingTotal: number;
  /** New `subscribe.confirmed` feed events in the window — a JOIN, not a request (a request that
   *  is still PENDING at window end is not counted here; it is already inside `pendingTotal`). */
  newlyActive: number;
  /** New `unsubscribe` feed events in the window (any cause — reply, one-click, or the dashboard's
   *  `סמן כמוסר`; `readFeed`'s `unsubscribe` type does not distinguish, and neither does this line). */
  newlyUnsubscribed: number;
  /** New hard-bounce suppressions in the window (`home.ts`'s `countHardBounces`, same predicate
   *  the Home action-strip's bounce card uses, different window). */
  newlyBounced: number;
  /** Broadcasts whose `completedAt` (from `listBroadcasts`, i.e. `v_broadcast_stats`) falls inside
   *  the window — status `sent` only; a `cancelled`/`failed` send is not "sent" for this line. */
  broadcasts: readonly DigestBroadcastOutcome[];
  /** File-request DECISIONS resolved in the window (`readFileLedger`'s own `.at`, which is
   *  `resolved_at ?? created_at` — the ledger's own "one row per decision" rule, §2.7). */
  filesRequested: number;
  /** Of `filesRequested`, how many are still `confirm_sent` (A3's unknown-requester confirm) —
   *  i.e. NOT yet delivered or denied. `filesRequested - filesPendingConfirmation` is the
   *  "handled" count the §4.11 sample's "— כולן טופלו" refers to. */
  filesPendingConfirmation: number;
  /** `inbound.quarantined` + `file.quarantined` feed events in the window — AC-I2's gate, both
   *  the generic inbound and the file-request path, exactly the feed categories §2.1D's "חסימות"
   *  filter chip already groups together. */
  quarantined: number;
  /** `inbound.rate_limited` + `file.rate_limited` feed events in the window — AC-I4, surfaced as
   *  "inbound anomalies" per the brief, distinct from an auth-failure quarantine. */
  rateLimited: number;
  /**
   * RT3-02 (`docs/review/28-red-team-pass3.md`) / RT4-08 (fix round 7B, `docs/review/
   * 31-red-team-pass4.md`): a real count of subscribers activated via an OPERATOR override
   * (`trust_basis = 'operator_release'`, migration 0161) within this window — `read.ts`'s own
   * comment has the exact query. Reported on its OWN line, deliberately never folded into
   * `newlyActive`, so a released message is never silently counted as an ordinary DMARC-verified
   * confirm (the exact laundering RT3-02 found). RT4-08 closed the gap between "wired" and
   * "flowing": the column existed three migrations before this field started reading it. */
  releasedByOperator: number;
  /** Drive connection tier (architecture §3.4): deliveries this window that fell back off the
   *  tenant's own connected Drive to the central account — read from the SAME `file_share.granted`
   *  audit `detail.degradedFrom` the fallback itself wrote (`domain/digest/read.ts`). */
  driveDegraded: number;
  /** R18-1: requesters in this window whom Google refused to share with from the owner's Drive
   *  (`file_requests.recipient_refused_at`). A count only: never an address. */
  driveRecipientsRefused: number;
  /** R19-1: when one customer Drive refused >= 3 distinct requesters in this window, that count (else 0).
   *  Replaces the per-recipient line: the account, not the recipients, is the subject. */
  driveAccountRefusals: number;
  /** `config.appBaseUrl`, scheme stripped (`https://app.swenlly.test` -> `app.swenlly.test`) plus
   *  `/home` — computed by the caller, because a scheme WOULD trip `assertTemplateRules`'s A9 link
   *  check (`domain/mail/templates.ts`) and this module has no config to strip it from. This is
   *  the sample's one deliberate non-essential link-shaped line (§4.11: "the last line is a link
   *  and is deliberately the only non-essential element — the digest is complete without it"). */
  homeUrl: string;
  /** R20-6: the outbound breaker paused this tenant's broadcasts (`tenants.outbound_paused_at`).
   *  Optional so every existing construction site is unaffected; `read.ts` always sets it. */
  outboundPaused?: boolean;
};

export type DigestContent = {
  /** Appended after `Swenlly · סיכום יומי: ` by `templates.ts` — kept separate so this module
   *  never has to know the "Swenlly · " brand prefix is a mail-envelope concern, not a content one. */
  subjectFragment: string;
  /** Body lines, AFTER the greeting and BEFORE the standard signature — both added by
   *  `templates.ts`'s `render()`, exactly like every other template. */
  lines: string[];
};

/** `RLM`-prefixed for §4.0 rule 8 (the URL starts with a Latin letter). */
const ltrLine = (s: string): string => (/^[\x21-\x7e]/.test(s) ? RLM + s : s);

function subjectFragment(input: DigestInput): string {
  const parts: string[] = [];
  if (input.newlyActive === 1) parts.push('נרשם חדש אחד');
  else if (input.newlyActive > 1) parts.push(`${input.newlyActive} נרשמים חדשים`);
  if (input.broadcasts.length === 1) parts.push('דיוור אחד');
  else if (input.broadcasts.length > 1) parts.push(`${input.broadcasts.length} דיוורים`);
  return parts.length > 0 ? parts.join(', ') : 'יום שקט';
}

function subscribersLine(input: DigestInput): string {
  const joined = input.newlyActive === 1
    ? 'הצטרף נרשם חדש אחד'
    : input.newlyActive > 1
      ? `הצטרפו ${input.newlyActive} נרשמים חדשים`
      : 'לא הצטרפו נרשמים חדשים היום';
  return `${joined}, וכעת יש בסך הכול ${input.activeTotal} נרשמים פעילים.`;
}

/** L4: the standing promise ("ממתינים לאישור... לא יקבלו דיוור") stated the same way Home does. */
function pendingLine(input: DigestInput): string {
  if (input.pendingTotal === 0) return 'אין אף אחד שממתין לאישור הצטרפות כרגע.';
  if (input.pendingTotal === 1) return 'ממתין לאישור הצטרפות אחד — הוא לא יקבל דיוור עד שיאשר.';
  return `${input.pendingTotal} ממתינים לאישור הצטרפות — הם לא יקבלו דיוור עד שיאשרו.`;
}

function broadcastLine(b: DigestBroadcastOutcome): string {
  const parts = [`${b.delivered} מתוך ${b.total} נמסרו`];
  if (b.bounced > 0) parts.push(`${b.bounced} חזרו`);
  if (b.complained > 0) parts.push(`${b.complained} סומנו כספאם`);
  return `הדיוור "${b.subject}" נשלח: ${parts.join(', ')}.`;
}

function filesLine(input: DigestInput): string {
  const handled = input.filesRequested - input.filesPendingConfirmation;
  const base = input.filesRequested === 1
    ? 'התקבלה בקשה אחת לקבלת קובץ'
    : `התקבלו ${input.filesRequested} בקשות לקבלת קובץ`;
  if (input.filesPendingConfirmation === 0) return `${base} — כולן טופלו.`;
  return `${base}, מתוכן ${handled} טופלו ו-${input.filesPendingConfirmation} ממתינות לאישור המבקש.`;
}

function quarantineLine(n: number): string {
  return n === 1
    ? 'הודעה אחת נחסמה: לא הצלחנו לאמת שהיא נשלחה באמת מהכתובת שהוצגה. לא בוצעה שום פעולה בעקבותיה.'
    : `${n} הודעות נחסמו: לא הצלחנו לאמת שהן נשלחו באמת מהכתובות שהוצגו. לא בוצעה שום פעולה בעקבותיהן.`;
}

function rateLimitedLine(n: number): string {
  return n === 1
    ? 'כתובת אחת נחסמה זמנית: יותר מדי בקשות בזמן קצר.'
    : `${n} כתובות נחסמו זמנית: יותר מדי בקשות בזמן קצר.`;
}

/** RT3-02 seam (see `DigestInput.releasedByOperator`'s own comment) — a distinct line, never
 *  merged into `subscribersLine`'s "confirmed" count. */
function releasedByOperatorLine(n: number): string {
  return n === 1
    ? 'הרשמה אחת שוחררה ידנית על ידי איש צוות Swenlly (לא אימות DMARC רגיל).'
    : `${n} הרשמות שוחררו ידנית על ידי איש צוות Swenlly (לא אימות DMARC רגיל).`;
}

/** Drive connection tier (architecture §3.4): "never a silent failure" made into a digest line —
 *  the same honesty rule `file.copy_rotated` already applies to the invisible Google-side
 *  rotation mechanic, extended to an invisible ACCOUNT swap. */
function driveDegradedLine(n: number): string {
  return n === 1
    ? 'קובץ אחד נשלח מהדרייב של Swenlly במקום מהדרייב שלכם, כי החיבור היה מושהה באותו הרגע.'
    : `${n} קבצים נשלחו מהדרייב של Swenlly במקום מהדרייב שלכם, כי החיבור היה מושהה באותם הרגעים.`;
}

/** R19-1 / RT9-01: "your Drive is refusing shares (N)" -- the owner is told the account is the problem. */
function driveAccountRefusalsLine(n: number): string {
  return `הדרייב שלכם מסרב לשתף קבצים (${n}). כדאי לבדוק את הגדרות השיתוף בחשבון גוגל שלכם.`;
}

/** R18-1 / RT8-02: "N recipients could not be shared from your Drive" -- a per-recipient refusal is
 *  surfaced to the owner as a count; the owner's Drive itself is untouched. */
function driveRecipientsRefusedLine(n: number): string {
  return n === 1
    ? 'נמען אחד לא יכול היה לקבל שיתוף מהדרייב שלכם (גוגל סירבה לשתף איתו).'
    : `${n} נמענים לא יכלו לקבל שיתוף מהדרייב שלכם (גוגל סירבה לשתף איתם).`;
}

/**
 * The whole point of the message (§4.11's own words). Always present, independent of whether
 * anything else happened — it is the heartbeat statement, not a conditional summary.
 */
const RAN_NORMALLY_LINE = 'המערכת פעלה כרגיל לאורך כל היום.';

export function composeDigest(input: DigestInput, lang: Lang = 'he'): DigestContent {
  if (lang === 'en') return composeDigestEn(input);
  const lines: string[] = [];
  lines.push(`מה קרה ב-24 השעות האחרונות (עד ${input.windowEndDate} בשעה ${input.windowEndTime}):`, '');

  lines.push(subscribersLine(input));
  lines.push(pendingLine(input));

  const eventLines: string[] = [];
  if (input.newlyUnsubscribed === 1) eventLines.push('נרשם אחד הסיר את עצמו מהרשימה.');
  else if (input.newlyUnsubscribed > 1) eventLines.push(`${input.newlyUnsubscribed} נרשמים הסירו את עצמם מהרשימה.`);

  if (input.newlyBounced === 1) eventLines.push('כתובת אחת חזרה (bounce) והוסרה אוטומטית מהרשימה.');
  else if (input.newlyBounced > 1) eventLines.push(`${input.newlyBounced} כתובות חזרו (bounce) והוסרו אוטומטית מהרשימה.`);

  for (const b of input.broadcasts) eventLines.push(broadcastLine(b));

  if (input.filesRequested > 0) eventLines.push(filesLine(input));

  if (input.quarantined > 0) eventLines.push(quarantineLine(input.quarantined));
  if (input.rateLimited > 0) eventLines.push(rateLimitedLine(input.rateLimited));
  if (input.releasedByOperator > 0) eventLines.push(releasedByOperatorLine(input.releasedByOperator));
  if (input.outboundPaused) eventLines.push(OUTBOUND_PAUSED_LINE);
  if (input.driveDegraded > 0) eventLines.push(driveDegradedLine(input.driveDegraded));
  if (input.driveAccountRefusals > 0) eventLines.push(driveAccountRefusalsLine(input.driveAccountRefusals));
  else if (input.driveRecipientsRefused > 0) eventLines.push(driveRecipientsRefusedLine(input.driveRecipientsRefused));

  const quietDay = input.newlyActive === 0 && input.newlyUnsubscribed === 0 && input.newlyBounced === 0
    && input.broadcasts.length === 0 && input.filesRequested === 0
    && input.quarantined === 0 && input.rateLimited === 0 && input.releasedByOperator === 0
    && input.driveDegraded === 0 && input.driveRecipientsRefused === 0 && input.driveAccountRefusals === 0
    && !input.outboundPaused;

  if (quietDay) {
    // L8: explicit quiet, not a blank space where a line would otherwise be.
    lines.push('', 'לא היו הרשמות חדשות, דיוורים, בקשות לקבצים או הודעות חסומות ב-24 השעות האחרונות.');
  } else {
    lines.push('', ...eventLines);
  }

  lines.push('', RAN_NORMALLY_LINE, '', `לצפייה בפרטים: ${ltrLine(input.homeUrl)}`);

  // §4.0 rule 2 / `assertTemplateRules`: <=72 chars per line. Every other line here is
  // fixed-shape and short, but a broadcast's SUBJECT is free text the owner typed (C5's own
  // lesson, `templates.ts`'s `wrap72` doc comment) — wrapped uniformly rather than only where it
  // seems necessary today, so a future line with unbounded interpolation is covered by
  // construction, not by remembering to add it.
  return { subjectFragment: subjectFragment(input), lines: lines.flatMap((l) => wrap72(l)) };
}
