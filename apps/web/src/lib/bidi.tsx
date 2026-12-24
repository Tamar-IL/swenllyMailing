/**
 * apps/web/src/lib/bidi.tsx — the mixed-LTR-in-RTL rules of UX flows §6.4, as components.
 *
 * §6.4 opens by calling this "the bug factory", and the consequence it names is concrete rather
 * than cosmetic:
 *
 *   > Unisolated, they render with trailing punctuation jumping to the wrong side
 *   > (`.david@gmail.com` instead of `david@gmail.com.`) — which in this product means an owner
 *   > **copies a broken address out of the UI.**
 *
 * That is why these are components and not a CSS class a developer must remember to add. There
 * are exactly three ways a string reaches the screen in this app, and each has one component:
 *
 *   <Machine>    a MACHINE string — address, token, URL, id, filename-with-Latin. Isolated LTR,
 *                mono face at 0.92em (visual §1.5 r1). Rule §6.4 r1.
 *   <Prominent>  a machine string that is the primary content of its line — the tenant address
 *                in the header, the URL in the paste block. Isolated LTR, product face, 1em.
 *   <UserText>   text of UNKNOWN direction that a person wrote: a display name, a subject line,
 *                a raw inbound body. `dir="auto"` lets the first strong character decide.
 *                Rule §6.4 r2.
 *
 * And two rules that are absences rather than components, stated here so they are not
 * "corrected" later:
 *
 *   - **Numbers get nothing.** §6.3: digits read LTR inside RTL text and the bidi algorithm
 *     already handles them. Wrapping a number in `<bdi>` is noise (§1.5 r7).
 *   - **Sentences are never concatenated.** §6.4 r4 forbids building a sentence by gluing a
 *     translated fragment to an LTR value at the string level, because the isolation has to
 *     happen at the RENDER boundary. Every Hebrew sentence in this app is a template with slots
 *     (see `i18n/he.ts` → `interpolate`), and the slot values arrive as elements, already
 *     isolated by the components below.
 */
import { Fragment } from 'react';
import type { ReactNode } from 'react';

export type MachineProps = {
  value: string | null | undefined;
  /** Rendered when the value is absent. `—` in muted text is the house style (visual §1.6). */
  fallback?: ReactNode;
  className?: string;
  /** In a table cell: truncate with an ellipsis, full value in `title` (visual §1.5 r3). */
  truncate?: boolean;
  title?: string;
  /** For an address in a narrow column. */
  wrapAtMarks?: boolean;
};

/**
 * A machine string. `<bdi>` is the element §6.4 r1 asks for: it isolates the run so the bidi
 * algorithm cannot let a neighbouring Hebrew character drag its punctuation across.
 */
export function Machine({ value, fallback = '—', className, truncate, title, wrapAtMarks }: MachineProps) {
  if (value === null || value === undefined || value === '') {
    return <span className="muted">{fallback}</span>;
  }
  const classes = ['ltr-machine', truncate ? 'truncate' : null, className].filter(Boolean).join(' ');
  // An address wraps only after @, + or a dot. `<wbr>` adds no character, so what is copied is the address.
  const text = wrapAtMarks && typeof value === 'string'
    ? value.split(/(?<=[@+.])/).map((part, i) => <Fragment key={i}>{i > 0 ? <wbr /> : null}<span className="address-part">{part}</span></Fragment>)
    : value;
  return <bdi className={classes} title={title ?? (truncate ? value : undefined)}>{text}</bdi>;
}

/** The same isolation, in the product face at full size: for a line whose content IS the string. */
export function Prominent({ value, fallback = '—', className }: MachineProps) {
  if (value === null || value === undefined || value === '') {
    return <span className="muted">{fallback}</span>;
  }
  return <bdi className={['ltr-prominent', className].filter(Boolean).join(' ')}>{value}</bdi>;
}

/**
 * Text a person wrote, whose direction we do not know. `dir="auto"` resolves it from the first
 * strong character — which is the only correct answer for a subject line that might be
 * `עדכון אלול` or might be `Monthly update`.
 *
 * Never `text-transform` or trim it (visual §1.6): a display name is the user's, and §4.0 r10 of
 * the flows doc forbids USING an inferred name at all, so the only thing left to get wrong is
 * mangling it on screen.
 */
export function UserText({ value, fallback = '—', className }: MachineProps) {
  if (value === null || value === undefined || value.trim() === '') {
    return <span className="muted">{fallback}</span>;
  }
  return <span dir="auto" className={className}>{value}</span>;
}

/**
 * A quoted raw message — an inbound body, a sent message, the certificate's evidence block.
 *
 * `unicode-bidi: plaintext` (in the stylesheet) is what actually makes this safe: EACH LINE
 * resolves its own direction, so a quoted mail that mixes an English header block with a Hebrew
 * body renders both correctly. Visual §13.1 changed this away from a monospace face on purpose —
 * no widely-installed monospace has Hebrew glyphs, so mono would silently fall back to a
 * different face, at a mismatched size, on the one screen that must look authoritative.
 */
export function Verbatim({ text, className }: { text: string; className?: string }) {
  return (
    <pre className={['quote-verbatim', className].filter(Boolean).join(' ')}>{text}</pre>
  );
}

/** U+200F RIGHT-TO-LEFT MARK. Only needed where markup does not exist — i.e. clipboard text. */
export const RLM = '‏';

/**
 * Prefix a line that BEGINS with an LTR token, for text that is going to the clipboard or into a
 * plain-text field, where `<bdi>` does not exist (§6.4 r6). The rendered UI never needs this —
 * it has elements.
 */
export const rlmPrefixLines = (text: string): string =>
  text.split('\n').map((line) => (/^\s*[A-Za-z0-9@#+\-_.:/]/.test(line) ? RLM + line : line)).join('\n');

const isDelim = (c: string): boolean => /[\s@<>()"',;]/.test(c);
const isTld = (c: string | undefined): boolean => c !== undefined && /[A-Za-z0-9-]/.test(c);

/**
 * Splits prose into [text, address, text, address, ...] like `split` with a capture group, in ONE linear pass.
 * An address is `local@domain.tld`: a run of non-delimiter characters, an `@`, a run containing a last `.` followed by
 * letters, digits or hyphens. The earlier single regex backtracked quadratically on a long token (0.5 s on 32,000
 * characters, review 89 m7); each `@` here looks only at its own two runs, and a run never contains an `@`.
 */
export function splitAddresses(text: string): string[] {
  if (!text.includes('@')) return [text];
  const out: string[] = [];
  let last = 0;
  let from = text.indexOf('@');
  while (from !== -1) {
    let start = from;
    while (start > last && !isDelim(text[start - 1]!)) start -= 1;
    let runEnd = from + 1;
    while (runEnd < text.length && !isDelim(text[runEnd]!)) runEnd += 1;
    let end = -1;
    if (start < from) {
      for (let d = runEnd - 1; d > from + 1; d -= 1) {
        if (text[d] === '.' && isTld(text[d + 1])) {
          end = d + 1;
          while (end < runEnd && isTld(text[end])) end += 1;
          break;
        }
      }
    }
    if (end === -1) { from = text.indexOf('@', from + 1); continue; }
    out.push(text.slice(last, start), text.slice(start, end));
    last = end;
    from = text.indexOf('@', end);
  }
  out.push(text.slice(last));
  return out;
}

/**
 * Prose that may hold an address: every address is its own `<bdi>` run, so the full stop or comma
 * next to it cannot be dragged across it by the bidi algorithm (doc 21 §12, visual §6.4 r1).
 */
export function IsolatedAddresses({ text }: { text: string }) {
  const parts = splitAddresses(text);
  return (
    <>
      {parts.map((p, i) => (i % 2 === 1
        // eslint-disable-next-line react/no-array-index-key
        ? <bdi key={i} className="ltr-machine">{p}</bdi>
        : p))}
    </>
  );
}

/**
 * A file name: the name isolated by its own direction, the extension as its own LTR run, so a Hebrew
 * name with a Latin extension keeps its dot and extension at the end (visual §8.4).
 */
export function FileName({ name, className }: { name: string; className?: string }) {
  const dot = name.lastIndexOf('.');
  const hasExt = dot > 0 && dot < name.length - 1 && !/\s/.test(name.slice(dot));
  return (
    <span className={className}>
      <bdi dir="auto">{hasExt ? name.slice(0, dot) : name}</bdi>
      {hasExt ? <bdi dir="ltr">{name.slice(dot)}</bdi> : null}
    </span>
  );
}
