export type Slots = Record<string, unknown>;

/** `{n:אזהרה אחת|# אזהרות}`: what is said of exactly one, and of any other number, whose place is `#`. */
const SLOT = /\{([a-zA-Z0-9_]+)(?::([^{}|]*)\|([^{}|]*))?\}/g;

/**
 * Split a template on its `{slot}` markers and substitute. Returns parts, never a joined string,
 * so a slot whose value is a React element survives (flows §6.4 r4: an LTR value is isolated by the renderer).
 */
export function interpolate(template: string, slots: Slots = {}): unknown[] {
  const parts: unknown[] = [];
  let index = 0;
  for (const match of template.matchAll(SLOT)) {
    if (match.index > index) parts.push(template.slice(index, match.index));
    // An unknown slot renders as the literal marker rather than as `undefined`: a visible
    // `{fileName}` is a bug report; a silent blank is a sentence that lies.
    const value = match[1]! in slots ? slots[match[1]!] : match[0], one = match[2], many = match[3];
    if (one === undefined || many === undefined || !(match[1]! in slots)) parts.push(value);
    else if (String(value) === '1') parts.push(one);
    else { const [before, after = ''] = many.split('#'); parts.push(before, value, after); }
    index = match.index + match[0].length;
  }
  if (index < template.length) parts.push(template.slice(index));
  return parts;
}
