/**
 * apps/api/src/domain/broadcast/filterLint.ts — AC-B4, the filter-safety lint (UX §2.4 pane C).
 *
 * Eleven rules, L-01 … L-11, implemented as written in the UX table, with the Hebrew "what · why
 * · fix" text verbatim, plus a twelfth the UX table does not name: L-12 blocks a MALFORMED
 * `{{swenlly:...}}` token — the integration-step fix for the lint/resolver grammar drift (see
 * the note by `lanePlaceholderPattern` below). The rules are DATA (`RULES` below) rather than a
 * chain of `if`s, so a reviewer can read the whole gate in one screen and the frontend can render
 * exactly what the server enforces.
 *
 * TWO SEVERITIES ONLY, and the difference is a product decision, not a style:
 *   - `block` — the send is refused. Not "discouraged": `assertSendable()` throws.
 *   - `warn`  — the send is allowed, but only after the owner has explicitly acknowledged it
 *               (`lint_warnings_acknowledged`, which 0010 makes a CHECK constraint).
 *
 * "[BE] the lint runs client-side for instant feedback AND server-side at send time; **the
 * server is authoritative** and refuses a send that fails a blocking rule." That sentence is why
 * this module is pure and has no database in it: the same function runs on the composer's draft
 * and on the row about to be sent, and neither can drift from the other.
 *
 * WHAT THIS LINT IS NOT. It is a filter-safety check, not a security control. It reads the
 * OWNER's own composed body — the owner is authenticated and is not the attacker in this threat
 * model. Untrusted input (an inbound message, a provider payload) never reaches here.
 */
import {
  anySwenllyTokenPattern, findLanePlaceholders, isWellFormedPlaceholder, lanePlaceholderPattern,
} from '../delivery/placeholder.ts';
import { sampleSpots } from '../design/gallery.ts';
import { PICTURE_WORDS, REPLY_LINE, WORDS } from '../design/words.ts';
import { fieldsWithoutFallback, NOBODY, personalise, unknownFields } from '../design/personalize.ts';
import { LINT_FIELDS_HE } from '../../i18n/people.he.ts';
import { LINT_SAMPLES_HE, LINT_UNFINISHED_HE } from '../../i18n/writing.he.ts';

/** `info` is said once and asks for nothing: it is in `findings`, never in `warnings` or `blocking`. */
export type LintSeverity = 'block' | 'warn' | 'info';

export type LintRuleId =
  | 'L-01' | 'L-02' | 'L-03' | 'L-04' | 'L-05' | 'L-06'
  | 'L-07' | 'L-08' | 'L-09' | 'L-10' | 'L-11' | 'L-12' | 'L-13' | 'L-14' | 'L-15' | 'L-16' | 'L-17' | 'L-18';

/** L-16, of the body alone: the footer comes on top. */
const HTML_WARN_BYTES = 90_000, HTML_MAX_BYTES = 96_000;

export type LintFinding = {
  rule: LintRuleId;
  severity: LintSeverity;
  /** The Hebrew "what · why · fix" sentence the composer shows, UX §2.4 verbatim. */
  message: string;
  /** Machine-readable context for the UI (the offending domain, size, count). */
  detail?: Record<string, unknown>;
};

export type LintInput = {
  /** The mail provider in use cannot carry a picture inside a message (only then `false`). */
  picturesSupported?: boolean;
  subject: string;
  bodyText: string;
  bodyHtml?: string | null;
  /** `bodyHtml` was rendered by `domain/design/render.ts` from blocks, not written by anyone. */
  designed?: boolean;
  /** Sample words of a ready design are only pointed at (L-15): a template keeps them on purpose, and a test shows them to the owner. */
  samplesAllowed?: boolean;
  /** Byte sizes of anything physically attached to the broadcast (L-07). */
  attachmentBytes?: readonly number[];
  /** AC-B6: is the `[פרסומת]` subject prefix required for this tenant (Settings §2.9 A)? */
  advertisingLabelRequired: boolean;
  /** AC-B6: the owner's identification line. Empty means the footer cannot be built (L-10). */
  senderIdentification: string;
  /** The rendered footer that will actually be appended (L-10 checks it, never assumes it). */
  footerText: string;
  /** L-03: domains that may be linked without a warning. Lowercase, no scheme. */
  linkAllowlist: readonly string[];
  /** L-07: A6 — the threshold is config, never a constant. */
  attachmentMaxBytes: number;
  /** The second subject of an A/B send. Held to every rule the first one is. */
  subjectB?: string | null;
  /**
   * The owner's own mailbox, when the body offers it as a "reply" button. Writing to the owner is not a way to get
   * a FILE, so L-05 must not count this address as the email path a download link needs beside it.
   */
  replyAddress?: string;
  /** L-14, for a designed message: blocks shown to one group only. */
  conditional?: { onlyConditional: boolean; missingGroups: readonly string[] };
  /** L-13, L-17: the keys (`fieldKey`) of the owner's own fields. Left out = not known here, and L-17 stays quiet. */
  fieldKeys?: ReadonlySet<string>;
  /** L-18: how many parts of a designed draft are begun and not finished (0: a design with nothing in it). They are not in `bodyText`. */
  unfinished?: number | null;
};

export type LintResult = {
  findings: LintFinding[];
  blocking: LintFinding[];
  warnings: LintFinding[];
  /** The `broadcast_lint_status` value this result implies. */
  status: 'pass' | 'warn';
  /** False when any blocking finding is present — the composer's disabled `שליחה` button. */
  sendable: boolean;
};

/** UX §2.4 item 2: the locked, non-editable subject chip. AC-B6's advertising label. */
export const ADVERTISING_LABEL = '[פרסומת]';

/**
 * UX §2.4 item 2: when commercial labelling is on, the subject is PREFIXED with a locked,
 * non-editable chip. Applying it here rather than trusting the client is what makes L-09
 * ("prefix removed by paste") a real check instead of a formality.
 */
export function applyAdvertisingLabel(subject: string, required: boolean): string {
  const trimmed = subject.trim();
  if (!required) return trimmed;
  return trimmed.startsWith(ADVERTISING_LABEL) ? trimmed : `${ADVERTISING_LABEL} ${trimmed}`.trim();
}

/** L-08's threshold, from the rule text ("Subject empty, or > 70 chars"). */
export const SUBJECT_MAX_CHARS = 70;

/**
 * ADV3 / architecture §3.0: a broadcast body carries a LANE PLACEHOLDER, never a provider URL.
 * `{{swenlly:file:<fileId>:lane:<laneId>}}`. L-05, L-06 and L-12 are expressed against this
 * grammar because it is the only file reference a body is allowed to contain.
 *
 * IMPORTED, not re-typed: this file used to keep its own copy — `[A-Za-z0-9_-]+` for the file id
 * and `[a-z-]+` for the lane — which is looser than `placeholder.ts`'s real grammar (a UUID and
 * the three named lanes). The drift meant the lint could believe a file was referenced by a
 * string the RESOLVER would never recognise, so a body could lint clean and still leave literal
 * `{{swenlly:...}}` text in front of a recipient. One parser, imported, is what makes that
 * impossible again.
 */
const HTML_IMG = /<img\b[^>]*>/gi;
const HTML_ANCHOR = /<a\b[^>]*\bhref\s*=\s*(["'])(.*?)\1[^>]*>([\s\S]*?)<\/a>/gi;
const MARKDOWN_IMAGE = /!\[[^\]]*\]\(([^)]+)\)/g;
const MARKDOWN_LINK = /(?<!!)\[([^\]]*)\]\(([^)]+)\)/g;
const CSS_BACKGROUND_IMAGE = /background(?:-image)?\s*:\s*url\s*\(/i;
const CID_REFERENCE = /\bcid:[A-Za-z0-9._%-]+/i;
/**
 * A picture of our own: written by `design/render.ts`, carried inside the message, never an address. Anything else that
 * looks like an image (a remote one, a `data:` one, a CSS background, one in hand-written HTML) is not this.
 */
const OWN_PICTURE = /<img src="cid:p[0-9a-f]{32}@pictures" (?:data-part="logo" )?width="\d+" alt="[^"<>]+" style="[^"<>]*">/g;
const LOGO = /<img src="cid:p[0-9a-f]{32}@pictures" data-part="logo" [^<>]*>/g;
const BARE_URL = /\bhttps?:\/\/[^\s<>"')\]]+/gi;

/**
 * L-02's threshold: below this many readable characters, a message with an image in it is
 * carrying its content in the image. Deliberately generous — the failure this blocks is "the
 * whole flyer is a JPEG", not "the note is short".
 */
const MEANINGFUL_TEXT_CHARS = 40;

const stripTags = (html: string): string => html.replace(/<[^>]*>/g, ' ');
/** The entities our own renderer writes. A URL is compared as an address, not as its escaped spelling. */
const decodeEntities = (s: string): string =>
  s.replaceAll('&quot;', '"').replaceAll('&#39;', "'").replaceAll('&lt;', '<').replaceAll('&gt;', '>').replaceAll('&nbsp;', ' ').replaceAll('&amp;', '&');
const stripPlaceholders = (text: string): string => text.replace(lanePlaceholderPattern(), ' ');

/** Everything a recipient could actually read, HTML part included, placeholders removed. */
function readableText(input: LintInput, withPictures: boolean): string {
  // Beside a picture only the owner's own words count: not the picture's description, not the business name and inbox
  // line the HTML adds around the blocks, not the renderer's sentence under a reply button.
  const text = input.designed && withPictures ? input.bodyText.replace(WORDS.pictureLine, ' ').replace(REPLY_LINE, ' ')
    : `${input.bodyText}\n${input.bodyHtml ? stripTags(input.bodyHtml) : ''}`;
  return stripPlaceholders(text)
    .replace(BARE_URL, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function hostOf(url: string): string | null {
  try { return new URL(url.trim()).hostname.toLowerCase(); } catch { return null; }
}

/** `mail.example.co.il` matches an allowlist entry of `example.co.il`. */
const isAllowlisted = (host: string, allowlist: readonly string[]): boolean =>
  allowlist.some((d) => host === d || host.endsWith(`.${d}`));

type LinkOccurrence = { href: string; visibleText: string };

/** Every link in the message, in both parts, with the text a recipient would actually see. */
function linksIn(input: LintInput): LinkOccurrence[] {
  const links: LinkOccurrence[] = [];
  const html = input.bodyHtml ?? '';
  for (const m of html.matchAll(HTML_ANCHOR)) {
    links.push({ href: decodeEntities(m[2] ?? ''), visibleText: decodeEntities(stripTags(m[3] ?? '')).trim() });
  }
  for (const m of input.bodyText.matchAll(MARKDOWN_LINK)) {
    links.push({ href: m[2] ?? '', visibleText: (m[1] ?? '').trim() });
  }
  // A bare URL printed as text is the SHAPE WE WANT (L-04's fix), so it is still recorded — L-03
  // cares about the destination whatever the shape — but its visible text equals its href.
  const alreadySeen = new Set(links.map((l) => l.href));
  for (const source of [stripPlaceholders(input.bodyText), decodeEntities(stripTags(html))]) {
    for (const m of source.matchAll(BARE_URL)) {
      const href = m[0];
      if (!alreadySeen.has(href)) links.push({ href, visibleText: href });
    }
  }
  return links.filter((l) => /^https?:/i.test(l.href.trim()));
}

/**
 * L-05's "email-request line". The two-button block's Button B always produces both of these, so
 * either one is proof that the email-only half of the audience has a way to ask for the file:
 *   - a `mailto:` anywhere in either part;
 *   - the `+file-<token>@` request address printed as plain text (§11's address grammar), which is
 *     the form that survives a filter stripping the anchor — the reason §3.1 rule 3 prints it.
 *
 * Deliberately NOT a Hebrew phrase match on "השיבו להודעה הזו": the reply affordance is real but
 * a lint that greps prose blocks a body the moment someone rewords it.
 */
// A real address after it: the bare word `mailto:` typed in a sentence is not a way to ask for anything.
const MAILTO = /\bmailto:[^\s"'<>@]+@[^\s"'<>@]+\.[^\s"'<>@]+/i;
const FILE_REQUEST_ADDRESS = /\+file-[a-z2-7]{26}@/i;

function hasEmailRequestPath(input: LintInput): boolean {
  const own = input.replyAddress ? `mailto:${input.replyAddress}` : null;
  const html = own === null ? input.bodyHtml ?? '' : (input.bodyHtml ?? '').replaceAll(own, '');
  const both = `${input.bodyText}\n${html}`;
  return MAILTO.test(both) || FILE_REQUEST_ADDRESS.test(both);
}

/**
 * Hosts whose links are a FILE HANDED OVER, as opposed to a web page. L-05 is named for Zoho
 * because that is the lane the product itself uses, but an owner pastes whatever their previous
 * workflow used. Known limit, stated rather than hidden: this is a list, so a share host nobody
 * listed is caught by L-03's warning rather than L-05's block. Broadening L-05 to every external
 * URL was considered and rejected — an owner linking their own shop's page is not the failure
 * this rule exists for, and a block that fires on ordinary links is a block owners learn to
 * route around.
 */
const FILE_SHARING_HOSTS = [
  'zoho.com', 'zoho.eu', 'zohoexternal.com', 'zohopublic.com', 'workdrive.com',
  'drive.google.com', 'docs.google.com', 'dropbox.com', 'dropboxusercontent.com',
  '1drv.ms', 'onedrive.live.com', 'sharepoint.com', 'wetransfer.com', 'we.tl',
  'box.com', 'mega.nz', 'mediafire.com', 'icloud.com',
];

const isFileSharingHost = (host: string): boolean =>
  FILE_SHARING_HOSTS.some((d) => host === d || host.endsWith(`.${d}`) || host.includes('workdrive'));

/** `{{swenlly:file:<id>:lane:<lane>}}` occurrences, grouped by file — the resolver's own parser. */
function filePlaceholders(input: LintInput): Map<string, Set<string>> {
  const byFile = new Map<string, Set<string>>();
  for (const source of [input.bodyText, input.bodyHtml ?? '']) {
    for (const p of findLanePlaceholders(source)) {
      const lanes = byFile.get(p.fileId) ?? new Set<string>();
      lanes.add(p.laneId);
      byFile.set(p.fileId, lanes);
    }
  }
  return byFile;
}

/**
 * L-12. Every `{{swenlly:...}}` span that is NOT one `findLanePlaceholders` would recognise: a
 * mistyped lane, a truncated id, a hand-edited token. The resolver's rule for anything it does
 * not recognise is "leave it in place" (`resolveLanePlaceholders`'s own docstring: a silently
 * dropped placeholder is a broadcast that looks fine and delivers nothing) — which means a
 * malformed token reaches a recipient as the literal braces-and-colons text unless something
 * upstream refuses the send first. This rule is that refusal.
 */
function malformedPlaceholders(input: LintInput): string[] {
  const bad = new Set<string>();
  for (const source of [input.subject, input.subjectB ?? '', input.bodyText, input.bodyHtml ?? '']) {
    for (const m of source.matchAll(anySwenllyTokenPattern())) {
      if (!isWellFormedPlaceholder(m[0])) bad.add(m[0]);
    }
  }
  return [...bad];
}

// ---------------------------------------------------------------------------------------------
// The rules. One entry per row of the UX §2.4 table, in order, with its text verbatim.
// ---------------------------------------------------------------------------------------------

type Rule = {
  id: LintRuleId;
  severity: LintSeverity | ((detail: Record<string, unknown>) => LintSeverity);
  /** Return `null` for "clean", or the finding's detail object. */
  check: (input: LintInput) => Record<string, unknown> | null;
  /** The Hebrew message. A function where the rule interpolates a value the owner needs. */
  message: (detail: Record<string, unknown>) => string;
};

/** The first subject that breaks a rule: an A/B send is only as compliant as its worse half. */
const firstOf = (subjects: string[], check: (s: string) => Record<string, unknown> | null): Record<string, unknown> | null => {
  for (const s of subjects) { const d = check(s); if (d) return d; }
  return null;
};

const RULES: Rule[] = [
  {
    id: 'L-01',
    // PRD AC-B4: pictures are a product choice, so our own (inside the message, with their words beside them) are a
    // warning the owner acknowledges. Every other kind of image stays refused: it would not load for our readers, and a
    // remote one could follow them.
    // A logo alone is only mentioned: it is on every message, and a warning on every message teaches people to skip them all.
    severity: (d) => (d['kind'] === 'logo' ? 'info' : d['kind'] === 'own' ? 'warn' : 'block'),
    check: (i) => {
      const all = i.bodyHtml ?? '';
      const own = i.designed ? [...all.matchAll(OWN_PICTURE)].length : 0;
      const html = i.designed ? all.replace(OWN_PICTURE, '') : all;
      const images = [...html.matchAll(HTML_IMG)].length
        + [...i.bodyText.matchAll(MARKDOWN_IMAGE)].length
        + [...html.matchAll(MARKDOWN_IMAGE)].length;
      const embedded = CSS_BACKGROUND_IMAGE.test(html) || CID_REFERENCE.test(html) || CID_REFERENCE.test(i.bodyText);
      if (images === 0 && !embedded) return own === 0 ? null : i.picturesSupported === false ? { kind: 'unsupported', images: own } : { kind: all.replace(LOGO, '').match(HTML_IMG) ? 'own' : 'logo', images: own };
      return { images, embedded };
    },
    message: (d) => (d['kind'] === 'own' ? PICTURE_WORDS.own : d['kind'] === 'logo' ? PICTURE_WORDS.logo : d['kind'] === 'unsupported' ? PICTURE_WORDS.unsupported :
      'יש בהודעה תמונה. · תוכנות הסינון מסירות תמונות — חלק מהנמענים יראו מלבן ריק. · '
      + 'הסירו את התמונה, או תארו את תוכנה במילים.'),
  },
  {
    id: 'L-02',
    // "Message is >60% image area / has no meaningful text". We cannot measure rendered area
    // without a layout engine, so the implementable half of the rule is the half that matters:
    // is there enough TEXT to stand on its own once every image is stripped? UX §2.4 pane B says
    // both previews render "images stripped", and §4.0 rule 1 says the plain part must be the
    // real message. The threshold is a judgement call, stated here rather than buried.
    severity: 'block',
    check: (i) => {
      // A logo is not content: a short note under one is still a short note.
      const hasImages = ((i.designed ? (i.bodyHtml ?? '').replace(LOGO, '') : i.bodyHtml ?? '').match(HTML_IMG)?.length ?? 0) > 0;
      const text = readableText(i, hasImages);
      if (text.length >= MEANINGFUL_TEXT_CHARS) return null;
      if (!hasImages && text.length > 0) return null;   // a short text-only note is fine
      return { textChars: text.length, minimum: MEANINGFUL_TEXT_CHARS, hasImages };
    },
    message: () =>
      'ההודעה כמעט כולה תמונה. · בלי התמונה לא יישאר כלום לקרוא. · כתבו את התוכן כטקסט.',
  },
  {
    id: 'L-03',
    severity: 'warn',
    check: (i) => {
      const hosts = new Set<string>();
      for (const link of linksIn(i)) {
        const host = hostOf(link.href);
        if (host && !isAllowlisted(host, i.linkAllowlist)) hosts.add(host);
      }
      return hosts.size === 0 ? null : { hosts: [...hosts] };
    },
    // Every site is named: the owner reads this line, not the detail, and an address they did not expect must not hide behind the first.
    message: (d) =>
      `יש קישור ${(d['hosts'] as string[]).length > 1 ? 'לאתרים' : 'לאתר'} ${(d['hosts'] as string[]).map((h) => `\u200E${h}\u200E`).join(', ')}. · אצל נמענים עם אינטרנט מסונן הקישור פשוט לא ייפתח. · `
      + 'אם זה קובץ — העלו אותו לכאן והוסיפו אותו כקובץ; כך הוא יגיע לכולם.',
  },
  {
    id: 'L-04',
    severity: 'block',
    check: (i) => {
      // A button whose full address is ALSO printed in the same HTML hides nothing: the reader sees where it goes
      // whether or not it opens. Only the HTML's own visible text counts, never the plain part the reader is not shown.
      // And only for our own renderer's output: hand-written HTML keeps the rule in its strict form.
      const printed = new Set(i.designed ? decodeEntities(stripTags(i.bodyHtml ?? '')).match(BARE_URL) ?? [] : []);
      const hidden = linksIn(i)
        .filter((l) => l.visibleText !== '' && l.visibleText.trim() !== l.href.trim() && !printed.has(l.href.trim()))
        .map((l) => l.visibleText);
      return hidden.length === 0 ? null : { texts: hidden };
    },
    message: (d) =>
      `הקישור מוסתר מאחורי המילים "${(d['texts'] as string[])[0]}". · `
      + 'אם הקישור לא נפתח, הנמען לא יידע לאן היה אמור להגיע. · הדביקו את הכתובת המלאה כטקסט גלוי.',
  },
  {
    id: 'L-05',
    // "Zoho public link present but no email-request line beside it."
    //
    // REWRITTEN IN THE INTEGRATION STEP, and the original was wrong in both directions. It was
    // written in Phase 4 against the ADV3 placeholder grammar alone, before Phase 5's two-button
    // generator existed, and it asked whether the same file also carried a `:lane:mailto`
    // placeholder. Two consequences, both found by re-checking it against a real generated block:
    //
    //   FALSE POSITIVE — `mailto` is not a lane in the placeholder grammar at all (the lanes are
    //   public-link | private-share | attachment), so `lanes.has('mailto')` could never be true.
    //   The generator emits Button B as a REAL `+file-<token>@` address, printed as text and as a
    //   `mailto:`, never as a placeholder. So the rule BLOCKED the product's own two-button block
    //   — the one shape that is guaranteed to serve both audiences.
    //
    //   FALSE NEGATIVE — the case the rule is actually named for, an owner pasting a raw Zoho or
    //   Drive URL with no email path beside it, contains no placeholder at all and so was never
    //   examined. It slipped through as an L-03 warning, which is acknowledgeable; the UX table
    //   says חסימה.
    //
    // So the rule now asks the question it is named for, over BOTH representations: is a file
    // being offered as a download link, with no way for the email-only half of the audience to
    // ask for it? The allowlist is deliberately NOT consulted — it says whether a link OPENS for
    // filtered internet, and this rule is about the people who have no browser in the first place.
    severity: 'block',
    check: (i) => {
      if (hasEmailRequestPath(i)) return null;

      const orphanFiles: string[] = [];
      for (const [fileId, lanes] of filePlaceholders(i)) {
        if (lanes.has('public-link') && !lanes.has('private-share') && !lanes.has('attachment')) {
          orphanFiles.push(fileId);
        }
      }
      const orphanHosts = [...new Set(
        linksIn(i).map((l) => hostOf(l.href)).filter((h): h is string => h !== null && isFileSharingHost(h)))];

      if (orphanFiles.length === 0 && orphanHosts.length === 0) return null;
      return { files: orphanFiles, hosts: orphanHosts };
    },
    message: () =>
      'הוספתם קישור להורדה בלי דרך חלופית. · לנמענים עם מייל בלבד הקישור לא יעבוד. · '
      + 'השתמשו בכפתור "הוספת קובץ" — הוא מוסיף אוטומטית את שתי הדרכים.',
  },
  {
    id: 'L-06',
    severity: 'warn',
    check: (i) => {
      const files = [...filePlaceholders(i).keys()];
      return files.length >= 2 ? { files } : null;
    },
    message: () =>
      'יש שני קבצים באותו דיוור. · לכל קובץ יש כתובת בקשה משלו, וקל להתבלבל ביניהן. · '
      + 'השאירו קובץ אחד לדיוור, או הסבירו בטקסט לאיזו כתובת לפנות לכל קובץ.',
  },
  {
    id: 'L-07',
    severity: 'block',
    check: (i) => {
      const over = (i.attachmentBytes ?? []).filter((n) => n > i.attachmentMaxBytes);
      return over.length === 0 ? null : { sizeBytes: Math.max(...over), limitBytes: i.attachmentMaxBytes };
    },
    // A6: the UX text says "20MB" but the threshold is CONFIG, so the message renders the real
    // size against the real limit rather than quoting a number the system does not use.
    message: (d) =>
      `הקובץ המצורף גדול מדי (${megabytes(d['sizeBytes'] as number)}MB). · `
      + 'הרבה שרתי דואר ותוכנות סינון יחסמו אותו. · העלו אותו כקובץ במערכת — נשלח אותו בדרך שעוברת.',
  },
  {
    id: 'L-08',
    severity: 'warn',
    check: (i) => firstOf([i.subject, ...(i.subjectB ? [i.subjectB] : [])], (raw) => {
      const subject = raw.trim();
      // "Empty" means the OWNER typed nothing. The `[פרסומת]` chip is prepended by the composer
      // and satisfies the database's `btrim(subject) <> ''` on its own, so measuring the raw
      // string would let a subject that reads only "[פרסומת]" through unremarked.
      const typed = subject.startsWith(ADVERTISING_LABEL)
        ? subject.slice(ADVERTISING_LABEL.length).trim() : subject;
      if (typed === '') return { reason: 'empty' };
      // Length, though, is measured on the WHOLE subject as sent: the rule is about what fits on
      // a phone, and the chip occupies that space too.
      if (subject.length > SUBJECT_MAX_CHARS) return { reason: 'too_long', chars: subject.length };
      return null;
    }),
    message: () => 'הנושא ארוך מדי / חסר. · בטלפון רואים רק את ההתחלה. · קצרו ל-6–8 מילים.',
  },
  {
    id: 'L-09',
    severity: 'block',
    check: (i) =>
      (i.advertisingLabelRequired
        ? firstOf([i.subject, ...(i.subjectB ? [i.subjectB] : [])], (s) => (s.trimStart().startsWith(ADVERTISING_LABEL) ? null : { subject: s })) : null),
    message: () => 'חסר הסימון "פרסומת" בנושא.',
  },
  {
    id: 'L-10',
    severity: 'block',
    check: (i) => {
      const problems: string[] = [];
      if (i.senderIdentification.trim() === '') problems.push('sender_identification');
      if (!containsOptOutInstruction(i.footerText)) problems.push('optout_instructions');
      return problems.length === 0 ? null : { missing: problems };
    },
    message: (d) => (!(d['missing'] as string[]).includes('optout_instructions')
      ? 'חסרים פרטי השולח בתחתית ההודעה. · החוק מחייב שהנמען יידע מי שלח לו ואיך ליצור קשר. · השלימו את "פרטי הזיהוי" בהגדרות, במקטע "פרטי העסק".'
      : 'חסרה הוראת הסרה בתחתית ההודעה. · אסור לשלוח דיוור בלי דרך להסיר. · השלימו בהגדרות.'),
  },
  {
    id: 'L-11',
    // Defensive: we never add a tracking pixel. The rule exists so a PASTED one is caught.
    severity: 'block',
    check: (i) => {
      const html = i.bodyHtml ?? '';
      const pixels = [...html.matchAll(HTML_IMG)].filter((m) => isTrackingPixel(m[0]));
      return pixels.length === 0 ? null : { count: pixels.length };
    },
    message: () =>
      'יש בהודעה רכיב מעקב. · הוא לא יעבוד אצל הנמענים ורק יפגע במסירה. · הסירו.',
  },
  {
    id: 'L-12',
    // Not in the UX table — the integration-step fix for the lint/resolver grammar drift. A
    // placeholder the resolver cannot parse is left as literal text at send time, so this rule
    // blocks BEFORE that can ever reach a recipient.
    severity: 'block',
    check: (i) => {
      const tokens = malformedPlaceholders(i);
      return tokens.length === 0 ? null : { tokens };
    },
    message: () =>
      'יש בהודעה קטע קובץ פגום. · קטע שלא בתבנית הנכונה יישלח כטקסט גולמי לנמענים, בלי קישור ובלי כפתור. · '
      + 'הסירו את הקטע והוסיפו את הקובץ מחדש דרך "הוספת קובץ".',
  },
  {
    id: 'L-13',
    // Most of a list built by e-mail has no name on record, so a bare `{שם}` reads as a gap for many readers.
    severity: 'warn',
    check: (i) => {
      const fields = [...new Set([i.subject, i.subjectB ?? '', i.bodyText].flatMap((t) => fieldsWithoutFallback(t, i.fieldKeys)))];
      return fields.length === 0 ? null : { fields };
    },
    message: (d) => (!/^\{\s*שם/.test((d['fields'] as string[])[0]!) ? LINT_FIELDS_HE.noFallback((d['fields'] as string[])[0]!) : `השדה ${(d['fields'] as string[])[0]} נשאר ריק אצל נמען שאין לנו את שמו. · הפנייה אליו תיראה חסרה. · `
      + 'הוסיפו מילה חלופית אחרי קו מפריד, למשל {שם|לקוחות יקרים}.'),
  },
  {
    id: 'L-14',
    severity: 'block',
    check: (i) => {
      const c = i.conditional;
      if (!c) return null;
      if (c.missingGroups.length > 0) return { reason: 'group_missing', groups: [...c.missingGroups] };
      return c.onlyConditional ? { reason: 'nothing_for_everyone' } : null;
    },
    message: (d) => (d['reason'] === 'group_missing'
      ? 'יש חלק בהודעה שמיועד לקבוצה שכבר אינה קיימת. · אי אפשר לדעת מי אמור לראות אותו. · בחרו לו קבוצה אחרת, או הציגו אותו לכולם.'
      : 'כל חלקי ההודעה מיועדים לקבוצות מסוימות. · נמען שאינו בהן יקבל הודעה ריקה. · השאירו לפחות חלק אחד שמוצג לכולם.'),
  },
  {
    id: 'L-15',
    // A ready-made design is sent as it stands more easily than an empty page is, and nobody means to mail `שם הפריט`.
    severity: (d) => (d['certain'] === true ? 'block' : 'warn'),
    check: (i) => {
      const { samples, places, certain } = i.designed ? sampleSpots(i.bodyText) : { samples: [], places: 0, certain: false };
      return places === 0 ? null : { samples, places, certain: certain && i.samplesAllowed !== true };
    },
    message: (d) => LINT_SAMPLES_HE(d['samples'] as string[], d['places'] as number, d['certain'] === true),
  },
  {
    id: 'L-16',
    // Gmail cuts a message at about 102 KB and hides the rest behind a link: the footer, and the way off the list, with it.
    // The way off must always be seen, so a body that leaves no room for the footer (and a reader's own name) is refused.
    severity: (d) => (d['tooLong'] === true ? 'block' : 'warn'),
    check: (i) => { const bytes = Buffer.byteLength(i.bodyHtml ?? '', 'utf8'); return bytes > HTML_WARN_BYTES ? { bytes, tooLong: bytes > HTML_MAX_BYTES } : null; },
    message: (d) => (d['tooLong'] === true
      ? 'ההודעה ארוכה מדי, ואי אפשר לשלוח אותה כך. · חלק מתיבות הדואר יחתכו את סופה, והוראות ההסרה לא ייראו. · קצרו אותה, או חלקו לשתי הודעות.'
      : 'ההודעה ארוכה מאוד. · חלק מתיבות הדואר חותכות אותה באמצע, ואז סוף ההודעה והוראות ההסרה לא נראים. · קצרו אותה, או חלקו לשתי הודעות.'),
  },
  {
    id: 'L-17',
    severity: 'warn',
    check: (i) => {
      const known = i.fieldKeys;
      const fields = known ? [...new Set([i.subject, i.subjectB ?? '', i.bodyText].flatMap((t) => unknownFields(t, known)))] : [];
      return fields.length === 0 ? null : { fields };
    },
    message: (d) => LINT_FIELDS_HE.unknown((d['fields'] as string[])[0]!),
  },
  {
    id: 'L-18',
    severity: 'block',
    check: (i) => (i.unfinished != null ? { unfinished: i.unfinished } : null),
    message: (d) => LINT_UNFINISHED_HE(d['unfinished'] as number),
  },
];

const megabytes = (bytes: number): string => (bytes / 1_000_000).toFixed(bytes >= 10_000_000 ? 0 : 1);

/** A 1×1, a zero-size, or a hidden image: the three shapes an open-tracker takes. */
function isTrackingPixel(tag: string): boolean {
  const dimension = (name: string): number | null => {
    const m = tag.match(new RegExp(`\\b${name}\\s*[=:]\\s*["']?\\s*(\\d+)`, 'i'));
    return m ? Number(m[1]) : null;
  };
  const w = dimension('width');
  const h = dimension('height');
  if (w !== null && w <= 1) return true;
  if (h !== null && h <= 1) return true;
  return /display\s*:\s*none|visibility\s*:\s*hidden/i.test(tag);
}

/**
 * AC-B6's third duty, checked against the RENDERED footer rather than against a settings flag:
 * the question is whether the recipient is actually told how to get off the list.
 */
export function containsOptOutInstruction(footerText: string): boolean {
  return /להסרה/.test(footerText) && /\+unsub-[a-z2-7]{26}@/.test(footerText);
}

/** Run every rule. Pure; the same call serves the composer's preview and the send gate. */
export function lintBroadcast(input: LintInput): LintResult {
  const findings: LintFinding[] = [];
  // A merge field is read both as typed and as a reader with no name gets it: the fallback is text of the message, and
  // `https://{שם|drive.google.com/x}` is a link for them.
  const nameless = (s: string): string => personalise(s, NOBODY);
  const asRead: LintInput = { ...input, subject: nameless(input.subject), subjectB: input.subjectB ? nameless(input.subjectB) : null,
    bodyText: nameless(input.bodyText), bodyHtml: input.bodyHtml ? nameless(input.bodyHtml) : input.bodyHtml ?? null };
  for (const rule of RULES) {
    const typed = rule.check(input), read = rule.check(asRead);
    // Both readings are reported: a site named only in a fallback must not hide behind one that was typed openly.
    const detail = typed && read ? Object.fromEntries(Object.entries(typed).map(([k, v]) => [k, Array.isArray(v) && Array.isArray(read[k]) ? [...new Set([...v, ...read[k]])] : v])) : typed ?? read;
    if (detail === null) continue;
    findings.push({ rule: rule.id, severity: typeof rule.severity === 'string' ? rule.severity : rule.severity(detail), message: rule.message(detail), detail });
  }
  const blocking = findings.filter((f) => f.severity === 'block');
  const warnings = findings.filter((f) => f.severity === 'warn');
  return {
    findings,
    blocking,
    warnings,
    status: warnings.length > 0 ? 'warn' : 'pass',
    sendable: blocking.length === 0,
  };
}

/** Every rule id, for the frontend's rail and for the test that proves none was dropped. */
export const LINT_RULE_IDS: readonly LintRuleId[] = RULES.map((r) => r.id);
