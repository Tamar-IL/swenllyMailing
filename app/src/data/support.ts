/** A message to the people who run Laiby. The draft survives closing the window, a change of screen and a failed send. */
export const SUPPORT_MAX = 4000
export type Draft = { id: string; text: string }
export const draft: Draft = { id: '', text: '' }
/** The same id goes with every try, so the server keeps one copy. A changed text is a new message. */
export function write(d: Draft, text: string, id: () => string) { if (text.trim() !== d.text.trim() || !d.id) d.id = id(); d.text = text }
export const supportError = (text: string) => (!text.trim() ? 'כתבו כאן מה קרה או מה חסר' : text.trim().length > SUPPORT_MAX ? `ההודעה ארוכה מדי. אפשר עד ${SUPPORT_MAX.toLocaleString('he-IL')} תווים` : undefined)
