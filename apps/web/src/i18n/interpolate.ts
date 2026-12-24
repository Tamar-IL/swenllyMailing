export type Slots = Record<string, unknown>;

/**
 * Split a template on its `{slot}` markers and substitute. Returns parts, never a joined string,
 * so a slot whose value is a React element survives (flows §6.4 r4: an LTR value is isolated by the renderer).
 */
export function interpolate(template: string, slots: Slots = {}): unknown[] {
  const parts: unknown[] = [];
  let index = 0;
  const pattern = /\{([a-zA-Z0-9_]+)\}/g;
  let match: RegExpExecArray | null;
  while ((match = pattern.exec(template)) !== null) {
    if (match.index > index) parts.push(template.slice(index, match.index));
    // An unknown slot renders as the literal marker rather than as `undefined`: a visible
    // `{fileName}` is a bug report; a silent blank is a sentence that lies.
    parts.push(match[1]! in slots ? slots[match[1]!] : match[0]);
    index = match.index + match[0].length;
  }
  if (index < template.length) parts.push(template.slice(index));
  return parts;
}
