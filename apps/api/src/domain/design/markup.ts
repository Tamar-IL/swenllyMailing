/**
 * apps/api/src/domain/design/markup.ts — the four inline styles a block's text may use, and nothing else:
 * `**bold**`, `__underline__`, `^^italic^^`, `==accent==`. An unbalanced marker is just the characters the
 * owner typed. Every character is escaped; a bare URL becomes a link whose visible text IS its address.
 */
export const escapeHtml = (s: string): string =>
  s.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;').replaceAll('"', '&quot;').replaceAll("'", '&#39;');

const TOKEN = /(https?:\/\/[^\s<>"'`*^]+)|\*\*([^*]+?)\*\*|\^\^([^^]+?)\^\^|==((?:(?!==).)+?)==|__((?:(?!__).)+?)__/gs;
/** Punctuation that ends the sentence, not the address. A loop, because `[...]+$` is quadratic on a run that is not at the end. */
const trailing = (url: string): string => {
  let n = url.length;
  while (n > 0 && '.,;:!?)]}'.includes(url[n - 1]!)) n--;
  return url.slice(n);
};

export type InlineStyle = { accent: string };

export function inlineHtml(text: string, style: InlineStyle, depth = 0): string {
  if (depth > 4) return escapeHtml(text);
  let out = '', last = 0;
  for (const m of text.matchAll(new RegExp(TOKEN.source, 'gs'))) {
    out += escapeHtml(text.slice(last, m.index));
    last = m.index + m[0].length;
    if (m[1] !== undefined) {
      const tail = trailing(m[1]);
      const url = m[1].slice(0, m[1].length - tail.length);
      out += /^https?:\/\/.+/i.test(url) ? linkHtml(url, style.accent) + escapeHtml(tail) : escapeHtml(m[1]);
    } else {
      const inner = inlineHtml(m[2] ?? m[3] ?? m[4] ?? m[5] ?? '', style, depth + 1);
      out += m[2] !== undefined ? `<strong>${inner}</strong>`
        : m[3] !== undefined ? `<em>${inner}</em>`
          : m[4] !== undefined ? `<span style="color:${style.accent};font-weight:bold">${inner}</span>`
            : `<span style="text-decoration:underline">${inner}</span>`;
    }
  }
  return (out + escapeHtml(text.slice(last))).replaceAll('\n', '<br>');
}

/** A link whose visible text is its own address, isolated so it does not reorder the Hebrew around it. */
export const linkHtml = (url: string, color: string): string =>
  `<a href="${escapeHtml(url)}" style="color:${color};text-decoration:underline;word-break:break-all" dir="ltr">${escapeHtml(url)}</a>`;

/** The plain-text part: the same words, markers removed. */
export function inlineText(text: string, depth = 0): string {
  if (depth > 4) return text;
  return text.replace(new RegExp(TOKEN.source, 'gs'), (all, url, b, i, a, u) =>
    (url !== undefined ? all : inlineText(b ?? i ?? a ?? u ?? '', depth + 1)));
}
