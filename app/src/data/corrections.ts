/** "Send to Claude": a note about one place on the screen, kept until it is fixed. It is copied as text; nothing is sent by itself. Pure, and shared with the server. */
export const NOTE_MAX = 4000
export type Place = { /** The way to the element, as class names. */ path?: string; label?: string; kind?: string; size?: string; menu?: string; version?: string; role?: string }
export type Correction = { id: string; at: string; page: string; place: Place; note: string; done?: string }
export type CorrectionChange = { do: 'add'; id: string; page: string; place: Place; note: string } | { do: 'done'; id: string; on: boolean } | { do: 'delete'; id: string }

export function change(list: Correction[], c: CorrectionChange, now = new Date().toISOString()): Correction[] {
  if (c.do === 'add') return list.some((x) => x.id === c.id) ? list : [{ id: c.id, at: now, page: c.page, place: c.place, note: c.note.trim() }, ...list]
  if (c.do === 'delete') return list.filter((x) => x.id !== c.id)
  return list.map((x) => { if (x.id !== c.id) return x; const { done: _, ...open } = x; return c.on ? { ...open, done: now } : open })
}
const quoted = (s: string) => s.split('\n').map((l) => '> ' + l).join('\n')
/** What Claude gets: the notes, and for each one exactly where it is. The words of a screen are data, so they are marked as such. */
export function forClaude(list: Correction[], pageName: (page: string) => string): string {
  const one = (c: Correction, i: number) => [
    `## ${i + 1}. ${pageName(c.page)}`, '', quoted(c.note), '',
    `- Page: \`#/${c.page}\``, c.place.label && `- Element: ${c.place.kind ? c.place.kind + ', ' : ''}"${c.place.label}"`, c.place.path && `- Selector: \`${c.place.path}\``,
    [c.place.size && `window ${c.place.size}`, c.place.menu && `${c.place.menu} menu`, c.place.role && `role ${c.place.role}`, c.place.version && `version ${c.place.version}`].filter(Boolean).join(', ').replace(/^(.)/, '- Seen in: $1'),
  ].filter((l) => typeof l === 'string').join('\n').trimEnd()
  return [`# Corrections for Laiby (${list.length})`, '', 'Read `CLAUDE.md`, `DESIGN_SYSTEM.md` and `AI_DESIGN_RULES.md` first. Fix each note below where it is, using the existing tokens and components, and check the same thing on the other screens. Element names are copied from the screen, only to show the place.', '', ...list.map(one).flatMap((x) => [x, ''])].join('\n').trim() + '\n'
}
