/** How a name or a line somebody typed goes into a mail of ours, in either language: nothing to press, and short lines. */
/**
 * One line of a name somebody typed (a business, a person, a message) inside a mail of OURS: no links, no line breaks, short
 * enough for a 72-character line. A mail program also turns a bare "example.com" into a link, so the dots that make a domain or
 * an address become spaces: the name can still be recognised and there is nothing to press.
 */
const DOMAIN = /[\p{L}\p{N}_-]+(?:[.\u3002\uFF0E\uFF61][\p{L}\p{N}_-]+)*[.\u3002\uFF0E\uFF61]\p{L}[\p{L}\p{N}-]+(?:[/:?#]\S*)?/gu;
export const said = (v: string | null | undefined, max = 30): string =>
  (v ?? '').normalize('NFC').replace(/[\u200B-\u200D\u2060\uFEFF]/g, '').replace(/[a-z][a-z0-9+.-]*:\/\/\S*/gi, '')
    .replace(DOMAIN, (d) => d.replace(/[/:?#].*$/u, '').replace(/[.\u3002\uFF0E\uFF61]/g, ' ')).replace(/\s+/g, ' ').trim().slice(0, max);

/** One line of the owner's own words in our mail: no address to click, and short enough for the 72-character rule. */
export const oneLine = (v: string, max: number): string => { const t = v.replace(/https?:\/\/\S*/gi, '').replace(/\s+/g, ' ').trim(); return [...t].length > max ? `${[...t].slice(0, max - 1).join('')}…` : t; };
export function wrap(text: string, width = 66): string[] {
  const lines: string[] = [];
  for (const word of text.split(' ')) {
    const last = lines.at(-1);
    if (last !== undefined && last.length + 1 + word.length <= width) lines[lines.length - 1] = `${last} ${word}`;
    else lines.push(oneLine(word, width));
  }
  return lines;
}
