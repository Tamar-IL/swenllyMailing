/** Workspace state and commands. The behaviour is ported one-to-one from the approved prototype.
    With a server that has a key, Laiby really writes (askLaiby); otherwise the agent is scripted (see SAMPLES) and nothing leaves the browser. */
import { spaced } from '../data/space'
import { keepsFrom } from '../data/trash'
import { useSyncExternalStore } from 'react'
import { flushSync } from 'react-dom'
import { closeDialog, closePop, toast } from '../ui/overlay'
import { brand, cleaned, initBlocks, isRich, isSimpleHtml, makeDoc, matchSample, NAMES, SAMPLES, type Block, type BlockType, type Doc, type DocKind, type Favorite } from './model'
import { api, connected } from '../data/api'
import { answer, recordsText, topicOf } from '../data/ask'
import { away, commit, db, leftToWrite, signOut } from '../data/db'
import type { Campaign } from '../data/types'
import * as dialogs from './dialogs'

type Job = { d: Doc; waiting: boolean; /** A real request is on its way: it can be stopped, not held. */ live?: true; paused?: boolean; since: number; delay: number; start: number; progress: number; status: string }
/** A deleted conversation waits here for thirty days, in this browser like the rest of it. */
export type Binned = { doc: Doc; at: string; /** The mail it was: its audience, and the time it missed. */ mail?: Campaign }
const KEY = spaced('laiby.workspace.v1'), BIN = spaced('laiby.bin.v1'), BIN_MAX = 1_500_000, FAV = spaced('laiby.favorites.v1')

/** Share of the split pane given to the panel, per screen family. */
export const SPLIT = { workspace: 53, detail: 38, mail: 47 }
export const ws = {
  data: [] as Doc[], current: null as Doc | null, seq: 10, collapsed: false, overlay: false,
  layout: 'split' as 'solo' | 'split' | 'focus', view: false, phone: false, zoom: 100, sw: 226, split: { ...SPLIT },
  storageOK: true, savedOnce: false, savedItems: [] as Favorite[],
  drafts: {} as Record<string, string>, quoted: {} as Record<string, string>, editIndex: -1,
  ed: null as number | null, ix: 0, past: [] as Block[][], next: [] as Block[][], typing: false, formatOpen: false, shelfOpen: false, codeBlock: null as Block | null,
  target: null as Block | null, updated: -1, job: null as Job | null, bubble: false, bubbleDraft: '', doneMsg: -1, fresh: false, /** A request that Laiby is answering now, about the open mail. */ asking: null as { text: string } | null, slash: -1, n: 0,
}
const read = <T,>(k: string): T | null => { try { return JSON.parse(localStorage.getItem(k) || 'null') as T } catch { return null } }
/** One page of the browser. Words that a page did not save yet carry its mark, so another page that saves its own list leaves them alone. */
const TAB = Math.random().toString(36).slice(2)
/** The list as this page opens it. Two pages may have left words of the same draft: the unsaved ones win over a mere mark of it, and two that differ both stay. */
export function adopt(list: Doc[], fresh: () => string): Doc[] {
  const by = new Map<string, number>(), out: Doc[] = []; let top = Math.max(0, ...list.map((d) => d.id)); const ids = new Set<number>()
  const add = (d: Doc) => { const id = ids.has(d.id) ? ++top : d.id; ids.add(id); out.push(id === d.id ? d : { ...d, id }) }
  for (const { tab: _, ...d } of list) {
    const at = d.key ? by.get(d.key) : undefined, was = at == null ? undefined : out[at]
    if (!was) { if (d.key) by.set(d.key, out.length); add(d) } else if (was.partial && !d.partial) out[at!] = { ...d, id: was.id }
    else if (!d.partial && JSON.stringify([was.title, was.blocks]) !== JSON.stringify([d.title, d.blocks])) { const { rev: _r, by: _b, edited: _e, ...own } = d; add({ ...own, key: fresh() }) }
  }
  return out
}
const taken = new Set<string>(), stored = read<Doc[]>(KEY); if (connected) for (const d of stored ?? []) if (d.tab) taken.add(JSON.stringify(d))
/** What other pages still have to save. What this page took over when it opened is its own by now. */
const others = (): Doc[] => { try { const raw = localStorage.getItem(KEY) ?? ''; return raw.includes('"tab":"') ? (JSON.parse(raw) as Doc[]).filter((d) => d.tab && d.tab !== TAB && !taken.has(JSON.stringify(d))) : [] } catch { return [] } }
export const newKey = () => 'd' + Date.now().toString(36) + '-' + Math.random().toString(36).slice(2, 10)
ws.data = (stored && connected ? adopt(stored, newKey) : stored) ?? (connected ? [] : SAMPLES).map((s, i) => makeDoc(s, i, ['היום', 'היום', 'אתמול', 'אתמול', 'השבוע', 'השבוע'][i]))
// A number is never used again, even after its conversation was deleted: a sent mail may still point to it.
const used = [...(read<{ docId?: number }[]>('laiby.mails.v1') ?? []), ...(read<{ campaigns?: { docId?: number }[] }>('laiby.demo.v2')?.campaigns ?? [])].map((c) => c.docId ?? 0)
let bin = (read<Binned[]>(BIN) ?? []).filter((x) => Date.parse(x.at) > keepsFrom().getTime())
ws.seq = Math.max(9, ...ws.data.map((d) => d.id), ...bin.map((x) => x.doc.id), ...used) + 1
ws.savedItems = read<Favorite[]>(FAV) ?? []

const listeners = new Set<() => void>()
export const emit = () => { ws.n++; flushSync(() => listeners.forEach((l) => l())) }
export const useWorkspace = () => { useSyncExternalStore((l) => { listeners.add(l); return () => listeners.delete(l) }, () => ws.n); return ws }
const $ = <T extends HTMLElement>(s: string) => document.querySelector<T>(s)
export const calm = matchMedia('(prefers-reduced-motion: reduce)')
export const sideFits = () => innerWidth > (inSplit() ? 1130 : 850)
/** Screens other than the workspace set this while their detail panel is open. */
export const shell = { split: false, key: 'workspace' as keyof typeof SPLIT }
const inSplit = () => (location.hash.replace(/^#\/?/, '').split('?')[0] ? shell.split : !!ws.current || !!ws.job)
export function smooth(f: () => void) { if (document.startViewTransition && !calm.matches) document.startViewTransition(() => { f(); emit() }); else { f(); emit() } }

export const version = () => ws.current?.versions.at(-1) ?? SAMPLES[0].slice(2)
export const blocks = () => (ws.current!.blocks ??= initBlocks(ws.current!.kind, version()))
const snapshot = () => structuredClone(blocks())
export const editing = () => !!ws.current && ws.ed === ws.current.id

/** Set by data/drafts.ts when there is a server: what of the conversations this browser keeps, and what happens after a change. */
export const keeper: { local?: () => Doc[]; changed?: () => void; opened?: (d: Doc) => void; mark?: (d: Doc) => { text: string; tip: string; bad?: boolean; run: () => void } | undefined } = {}
/** How a conversation is named in an address: the same for everyone when a server keeps it. */
export const refOf = (d: Doc) => d.key ?? String(d.id)
/** The names that were given to mails before drafts had a server. */
const names = new Map((connected ? read<{ docId?: number; id: string }[]>(spaced('laiby.mails.v1')) ?? [] : []).map((c) => [c.docId, c.id]))
/** Gives every draft its lasting name, also the ones in the bin. Done before anything arrives from the server, so no draft is taken for a new one. */
export const nameAll = () => { for (const d of [...ws.data, ...bin.map((x) => x.doc)]) if (d.kind !== 'talk') d.key ??= names.get(d.id) ?? newKey() }
export function save() {
  if (connected) { nameAll(); keeper.changed?.() }
  for (;;) {
    try { localStorage.setItem(KEY, JSON.stringify(keeper.local ? [...keeper.local().map((d) => (d.partial || d.kind === 'talk' ? d : { ...d, tab: TAB })), ...others()] : ws.data)); ws.storageOK = true; ws.savedOnce = true; return } catch { ws.storageOK = false }
    if (!bin.length) return // work in progress comes before what was deleted: the oldest of it makes room
    setBin(bin.slice(0, -1))
  }
}
export function writeVersion(list: Block[], title: string, old: Block[], c = ws.current!) {
  const n = c.versions.length + 1
  ;(c.designHistory ??= {})[n] = old
  ;(c.notes ??= {})[n] = { title, at: Date.now() }
  c.blocks = structuredClone(list)
  const v = c.versions.at(-1)!.slice()
  for (const b of list) if (b.slot != null) v[b.slot] = b.text
  c.versions.push(v)
}
export function checkpoint() {
  const c = ws.current
  if (!c?.pending) return
  const orig = c.pending
  delete c.pending
  if (JSON.stringify(orig) !== JSON.stringify(blocks())) writeVersion(blocks(), 'עריכה ידנית', orig)
  ws.past = []; ws.next = []; ws.typing = false
}
export function versionBlocks(n: number) {
  const c = ws.current!
  return n === c.versions.length ? snapshot() : structuredClone(c.designHistory?.[n + 1] ?? initBlocks(c.kind, c.versions[n - 1]))
}
const bumpDoc = () => { const c = ws.current!; c.day = 'היום'; ws.data = [c, ...ws.data.filter((d) => d !== c)] }
const leaveEditor = () => { ws.ed = null; ws.codeBlock = null; ws.formatOpen = ws.shelfOpen = false; ws.past = []; ws.next = []; ws.typing = false }

export function restoreVersion(n: number) {
  writeVersion(versionBlocks(n), 'שחזור גרסה ' + n, snapshot())
  ws.target = null; leaveEditor(); closeDialog(); save(); highlight(); emit(); scrollEnd()
  toast('גרסה ' + n + ' שוחזרה כגרסה ' + ws.current!.versions.length)
}
export function highlight() { ws.fresh = true; setTimeout(() => { ws.fresh = false }, 600) }
export function scrollEnd() { const l = $('.messages'); if (l) l.scrollTop = l.scrollHeight }

/* Conversations */
export function openChat(id?: number, to = '') {
  if (ws.current?.pending) { checkpoint(); save() }
  if (ws.asking) stopAsking()
  ws.target = null; leaveEditor(); ws.zoom = 100; stopWork(false); ws.editIndex = -1; ws.doneMsg = -1; ws.updated = -1
  ws.current = ws.data.find((d) => d.id === id) ?? null
  if (ws.current?.unread) { ws.current.unread = false; save() }
  if (ws.current) keeper.opened?.(ws.current)
  ws.phone = ws.view = false; ws.layout = 'split'; ws.overlay = false; ws.slash = -1
  closeDialog(); closePop()
  if (location.hash.replace(/^#\/?/, '') !== to) location.hash = '#/' + to
  emit(); scrollEnd()
}
/** Opens a mail in the full editor, for writing by hand. */
export const writeDoc = (id: number) => { const d = ws.data.find((x) => x.id === id); openChat(id, 'write/' + (d ? refOf(d) : id)) }
/** A mail that begins without a request to Laiby. */
export function byHand(title: string, blocks: Block[]) {
  // The parts Laiby knows how to change are marked, so a request really changes this mail.
  const list = structuredClone(blocks), mark = (slot: number, ...types: BlockType[]) => { const b = list.find((x) => types.includes(x.type)); if (b) b.slot = slot; return b?.text ?? '' }
  const d: Doc = { ...makeDoc([title, `התחלתי את ״${title}״ בעצמי`, mark(0, 'subject'), mark(1, 'cover', 'heading') || title, mark(2, 'text'), mark(3, 'cta')], ws.seq++, 'היום'), pin: false, blocks: list }
  d.msgs[1] = 'אפשר לכתוב ישירות במייל. אם צריך עזרה, אפשר לבקש ממני שינוי במייל כולו או בבלוק אחד.'
  ws.data.unshift(d); save(); writeDoc(d.id); edit()
}
export function newSession(draft?: string) {
  openChat()
  if (draft != null) { ws.drafts.new = draft; emit() }
  const focus = () => { const t = $<HTMLTextAreaElement>('.composer textarea'); t?.focus(); t?.setSelectionRange(t.value.length, t.value.length) }
  if ($('.composer textarea')) focus(); else setTimeout(focus, 60)
}
export function toggleSide() {
  if (ws.overlay) { ws.overlay = false; return emit() }
  if (sideFits()) return smooth(() => { ws.collapsed = !ws.collapsed })
  ws.overlay = true; emit()
}
export function panel(v: 0 | 1 | 2) { stopWork(false); smooth(() => { ws.layout = (['solo', 'split', 'focus'] as const)[v]; ws.view = v !== 0 && innerWidth <= 850 }) }
/** Beginnings the owner finishes, when Laiby really writes. */
export const OPENERS = ['כתבי הזמנה ל', 'כתבי מייל ברוכים הבאים למי שהצטרפו לרשימה. אנחנו ', 'כתבי ניוזלטר על ', 'כתבי תזכורת ל', 'כתבי מייל שמציע לקבל קובץ על ', 'כתבי הודעה על שינוי בשעות: ']
export function start(i: number, text?: string) { if (real()) { closeDialog(); return text ? void askLaiby(text) : newSession(OPENERS[i]) } const s = SAMPLES[i].slice(); if (text) s[1] = text; void produce(makeDoc(s, ws.seq++, 'היום')) }
export function build(n: 1 | 2, t?: string) {
  const s = n === 1
    ? ['מסלול למנויים חדשים', 'צרי תרשים זרימה למנויים חדשים', 'הצטרפות מאושרת לרשימה', 'ברוכים הבאים לסטודיו', 'יומיים', 'טיפ ראשון לצילום באור טבעי']
    : ['טופס הצטרפות לדיוור', 'צרי טופס הרשמה לניוזלטר', 'טיפ קטן, פעם בשבוע.', 'הצטרפו לסטודיו אגוז וקבלו בכל יום ראשון טיפ לצילום מוצרים בבית.', 'כתובת המייל שלך', 'אני רוצה להצטרף']
  if (t) s[1] = t
  const d = makeDoc(s, ws.seq++, 'היום')
  d.kind = n === 1 ? 'flow' : 'form'
  d.msgs[1] = n === 1 ? 'הכנתי מסלול עם שני מיילים והמתנה של יומיים ביניהם. אפשר לשנות את שלבי המסלול.' : 'הכנתי טופס קצר עם שדה מייל אחד. אפשר לערוך את הכותרת ולנסות את כפתור ההצטרפות.'
  void produce(d)
}
export function update(v: string[], t: string, a: string) {
  stopWork(false); leaveEditor(); checkpoint()
  const c = ws.current!
  ;(c.notes ??= {})[c.versions.length + 1] = { title: 'עדכון בשיחה', at: Date.now() }
  if (c.blocks) {
    ;(c.designHistory ??= {})[c.versions.length + 1] = snapshot()
    for (const b of c.blocks) if (b.slot != null && v[b.slot] !== version()[b.slot]) { b.text = v[b.slot]; delete b.rich; delete b.plain }
  }
  c.versions.push(v); c.msgs.push(t, a); bumpDoc(); save(); closeDialog(); highlight(); emit(); scrollEnd()
}
export function change(i: number, t?: string) {
  if (real()) { closeDialog(); return void askLaiby(t || ['קצרי את המייל', 'שני את שורת הנושא', 'הוסיפי נימה אישית, עם השם של מי שקוראים', 'הציעי סיום אחר'][i]) }
  const c = ws.current!, v = version().slice(), base = c.versions[0]
  if (!blocks().some((b) => b.slot === [2, 0, 2, 3][i])) return toast(i === 3 ? 'אין במייל הזה שורת סיום. אפשר להוסיף אותה בעורך.' : 'החלק הזה הוסר מהמייל. אפשר להוסיף אותו בעורך.')
  if (i === 0) { v[2] = v[2].split('\n\n').at(-1)!.split('. ')[0].replace(/\.$/, '') + '.'; if (v[2] === version()[2]) return toast('הטיוטה כבר קצרה. אפשר לערוך אותה ידנית.') }
  if (i === 1) v[0] = v[0] === base[0] ? 'סטודיו אגוז | ' + v[1].replace(/\.$/, '') : base[0]
  if (i === 2) v[2] = v[2].startsWith('היי {{שם}}') ? base[2] : 'היי {{שם}}, שמחה שאנחנו בקשר!\n\n' + v[2].split('\n\n').at(-1)
  if (i === 3) v[3] = v[3] === base[3] ? 'יש לכם שאלה? כתבו לי בחזרה, אשמח לעזור.' : base[3]
  update(v, t || ['קצרי את המייל', 'שני את שורת הנושא', 'שני את הטון האישי', 'הציעי סיום אחר'][i], [blocks().some((b) => b.slot === 3) ? 'קיצרתי את הטקסט והשארתי את ההזמנה לתגובה.' : 'קיצרתי את הטקסט.', 'עדכנתי את שורת הנושא. גוף המייל נשאר כפי שהיה.', 'עדכנתי את הפתיחה של המייל.', 'עדכנתי את השורה האחרונה.'][i])
}
export function quick() {
  const f = ws.current!.kind === 'flow', v = version().slice(), j = f ? 2 : 3
  v[j] = f ? (v[j] === 'יומיים' ? 'שלושה ימים' : 'יומיים') : v[j] === 'להרשמה' ? 'אני רוצה להצטרף' : 'להרשמה'
  update(v, f ? 'שני את זמן ההמתנה' : 'שני את נוסח הכפתור', 'עדכנתי את ' + (f ? 'זמן ההמתנה' : 'הכפתור') + ' ל״' + v[j] + '״.')
}
export const draftKey = () => String(ws.current?.id ?? 'new')
export function submitText() {
  if (ws.asking) return
  const c = ws.current, t = (ws.drafts[draftKey()] ?? '').trim(), clear = () => { delete ws.drafts[draftKey()] }
  if (!t) return ws.target ? dialogs.targetHelp() : dialogs.ideas()
  if (ws.job) return
  if (real() && (!c?.kind || c.kind === 'talk')) {
    // What the owner's own data answers is answered from it, without a request.
    const k = c && !c.kind ? undefined : topicOf(t), known = k && (k === 'buy' || k === 'domain' || k === 'records' || k === 'file') && /\?|^(?:איך|איפה|היכן)\s/.test(t)
    if (!known) { if (!c && /תרשים זרימה|אוטומצי/.test(t)) { clear(); return build(1, t) } if (!c && /טופס הרשמה|טופס הצטרפות/.test(t)) { clear(); return build(2, t) } return void askLaiby(t) }
  }
  if (/שלחי עכשיו|שלח עכשיו|שליחה עכשיו/.test(t)) return toast('אין שליחה בפועל במצב הדגמה')
  if (ws.target) return targetChange(t)
  if (c && ws.quoted[c.id]) return sendQuote(t)
  // Questions about a domain or a file are answered in any conversation, and never taken for a mail to write.
  const k = !c || c.kind === 'talk' || /\?|^(?:איך|איפה|היכן)\s/.test(t) ? topicOf(t) : undefined, help = k === 'buy' || k === 'domain' || k === 'records' || k === 'file' ? `${[answer(db(), k).text, recordsText(answer(db(), k))].filter(Boolean).join('\n\n')}\n\nהכול נמצא בלשונית ״בעצמי״, במסך ״${k === 'file' ? 'קבצים' : 'דומיין'}״.` : ''
  if (help && c && c.kind !== 'talk') { clear(); return dialogs.guide(answer(db(), k!)) }
  if (c?.kind === 'flow' && /המתנ|ימים|יום/.test(t)) { clear(); return quick() }
  if (c?.kind === 'form' && /כפתור/.test(t)) { clear(); return quick() }
  const n = help ? 0 : /תרשים|זרימה|אוטומצי|מסלול/.test(t) ? 1 : /טופס/.test(t) ? 2 : 0
  if (n && (!c || c.kind === 'talk' || /צור|צרי|תכין|תכיני/.test(t))) { clear(); return build(n, t) }
  if (c?.kind && c.kind !== 'talk') return edit()
  if (!c || c.kind === 'talk') {
    clear()
    if (!help && /מייל|תבנית|ניוז|דיוור|הזמנ|סדנ|תזכור/.test(t) && !/^איך|^מה |^למה/.test(t)) return start(Math.max(matchSample(t), 0), t)
    const d: Doc = c || { kind: 'talk', title: t.slice(0, 36), id: ws.seq++, msgs: [], day: 'היום', versions: [] }
    d.msgs.push(t, help || 'אפשר להתחיל מתבנית מייל, לבנות תהליך אוטומטי או להכין טופס הרשמה. בחרי מה ליצור כדי לראות דוגמה בסביבת העבודה.')
    if (!c) ws.data.unshift(d)
    save(); return openChat(d.id)
  }
  if (/שלחי/.test(t)) return toast('זו הדגמה בלבד. לא נשלח מייל.')
  const i = [/קצר|תמצ/, /נושא/, /אישי|חם|חמימ/, /סיום|הנעה/].findIndex((r) => r.test(t))
  if (i < 0) return dialogs.unsupported()
  clear(); change(i, t)
}

/* Messages */
export function setQuote(s: string) {
  if (!ws.current || ws.job) return
  ws.target = null; ws.quoted[ws.current.id] = s; getSelection()?.removeAllRanges(); closePop(); emit(); $('.composer textarea')?.focus()
}
export function cancelMsg() { const y = $('.messages')?.scrollTop ?? 0; ws.editIndex = -1; emit(); $('.messages')!.scrollTop = y }
export function editMsg(i: number) { if (!ws.job) { ws.editIndex = i; emit() } }
export function retryMsg(i: number, revised?: string) {
  if (ws.job || ws.asking) return
  if (real() && (!ws.current!.kind || ws.current!.kind === 'talk')) {
    // Asked again: from the mail as it was before the last answer changed it.
    checkpoint()
    const cur = ws.current!, at = i - (i % 2), last = at === cur.msgs.length - 2, n = cur.versions.length, made = last && cur.answered === n
    ws.editIndex = -1
    const from = made ? (n > 1 ? versionBlocks(n - 1) : []) : undefined, [, one, rest] = cur.msgs[at].match(/^.+ · בלוק (\d+)\n([^]*)$/) ?? [, '', cur.msgs[at]]
    return void askLaiby((revised ?? rest)!.replace(/^.+ · בלוק \d+\n/, ''), from, one && !cur.kind && (from ?? blocks())[+one - 1] ? +one - 1 : undefined)
  }
  const cur = ws.current!, index = i - (i % 2), txt = revised || cur.msgs[index], d = structuredClone(cur)
  d.msgs = d.msgs.slice(0, index)
  if (d.quotes) for (const k of Object.keys(d.quotes)) if (+k > index) delete d.quotes[+k]
  let reply = cur.msgs[index + 1]
  if (revised && txt !== cur.msgs[index]) {
    if (!d.kind) {
      delete d.blocks
      const j = matchSample(txt)
      if (j >= 0) { d.versions = [SAMPLES[j].slice(2)]; reply = 'הכנתי טיוטה מעודכנת לפי הדוגמה של ' + SAMPLES[j][0] + '.' }
      else if (/קצר/.test(txt)) { const v = d.versions.at(-1)!.slice(); v[2] = v[2].split('. ')[0] + '.'; d.versions.push(v); reply = 'קיצרתי את הטיוטה.' }
      else reply = 'הבקשה עודכנה. במצב הדגמה אפשר לשנות את הטיוטה ידנית או לבחור פעולת עריכה.'
    } else reply = 'הבקשה עודכנה. במצב הדגמה אפשר לבחור את הפעולה הבאה מתוך האפשרויות בשיחה.'
  }
  if (index + 2 < cur.msgs.length) { d.id = ws.seq++; delete d.key; delete d.rev; delete d.edited; d.pin = false; d.title = cur.title + ' · גרסה נוספת'; d.day = 'היום'; toast('המשך השיחה המקורית נשמר בהיסטוריה') }
  else if (!revised) reply = reply.startsWith('הכנתי שוב. ') ? reply.replace('הכנתי שוב. ', '') : 'הכנתי שוב. ' + reply
  d.msgs.push(txt, reply); d.replay = true; ws.editIndex = -1
  if (d.kind === 'talk') { delete d.replay; ws.data = [d, ...ws.data.filter((x) => x.id !== d.id)]; save(); return openChat(d.id) }
  void produce(d)
}
function sendQuote(t: string) {
  const d = ws.current!, i = d.msgs.length
  ;(d.quotes ??= {})[i] = ws.quoted[d.id]
  delete ws.quoted[d.id]; delete ws.drafts[d.id]
  if (!d.kind && /קצר|תמצ/.test(t)) { const v = version().slice(); v[2] = v[2].split('. ')[0].replace(/\.$/, '') + '.'; return update(v, t, 'קיצרתי את הטיוטה.') }
  if (!d.kind && /נושא/.test(t)) return change(1, t)
  if (d.kind === 'flow' && /המתנ|יום|ימים/.test(t)) { const v = version().slice(); v[2] = t.match(/(?:\d+|שלושה|ארבעה|שני) ימים|יומיים|יום אחד/)?.[0] || 'שלושה ימים'; return update(v, t, 'עדכנתי את זמן ההמתנה.') }
  d.msgs.push(t, 'הציטוט צורף לבקשה. בהדגמה אפשר לערוך את התוכן ישירות או לבחור אחת מפעולות העריכה.')
  save(); emit(); scrollEnd()
}

/* Laiby herself */
/** The server has a key, so requests are really answered. */
export const real = () => connected && !!db().studio.writes
let run = 0
export function stopAsking() { run++; const t = ws.asking?.text; ws.asking = null; if (t) ws.drafts[draftKey()] = t; emit() }
/** Asks, and puts the answer in the mail as a version of its own, so one step brings the earlier one back. `from`: the mail to begin from, when it is not the open one. */
export async function askLaiby(t: string, from?: Block[], only?: number) {
  if (ws.job || ws.asking) return
  const left = db().studio.writes; if (left && !left.left) return toast('הבקשות ללייבי לחודש הזה הסתיימו', { label: 'למסלול', run: () => { location.hash = '#/plan' } })
  const c = ws.current, talk = c?.kind === 'talk' || !c, me = ++run, key = draftKey(), quote = c && ws.quoted[c.id]
  if (c && !talk) { checkpoint(); leaveEditor() }
  const was = talk ? '' : JSON.stringify(blocks()), base = structuredClone(talk ? [] : from ?? blocks()), said = (c?.msgs ?? []).slice(-8).map((text, i, l) => ({ who: (c!.msgs.length - l.length + i) % 2 ? 'laiby' as const : 'owner' as const, text }))
  const shown = (only === undefined ? '' : `${NAMES[base[only].type]} · בלוק ${only + 1}\n`) + t
  delete ws.drafts[key]; ws.slash = -1; ws.doneMsg = -1; ws.updated = -1; closePop(); closeDialog()
  let wait: Job | undefined
  if (talk) { wait = { d: { id: -1, title: t.slice(0, 36), day: 'היום', msgs: [t, ''], versions: [] }, waiting: true, live: true, since: 0, delay: 0, start: 0, progress: 0, status: 'כותבת את המייל' }; ws.job = wait } else ws.asking = { text: t }
  emit(); scrollEnd()
  const gone = () => me !== run || (wait ? ws.job !== wait : ws.current !== c)
  try {
    const r = await api.laiby({ request: quote ? `בהמשך לדברים האלה: ״${quote.slice(0, 1200)}״\n${t}` : t, mail: base.map((b) => ({ type: b.type, text: b.type === 'html' ? '' : b.text ?? '' })), ...(only === undefined ? {} : { only }), talk: said })
    leftToWrite(r.writes); if (gone()) { if (me === run) { ws.asking = null; ws.drafts[key] ??= t; emit() } return }
    // Someone else changed the mail while Laiby wrote. Their words stay.
    if (!talk && r.mail && JSON.stringify(blocks()) !== was) throw new Error('הדיוור השתנה בינתיים, ולכן הנוסח של לייבי לא נכנס. אפשר לבקש שוב')
    if (c && quote) { (c.quotes ??= {})[c.msgs.length] = quote; delete ws.quoted[c.id] }
    ws.job = null; ws.asking = null; ws.target = null
    const list = r.mail && withLooks(r.mail, base)
    if (talk) {
      if (!list) { const d: Doc = c ?? { kind: 'talk', title: t.slice(0, 36), id: ws.seq++, msgs: [], day: 'היום', versions: [] }; d.msgs.push(t, r.reply); if (!c) ws.data.unshift(d); ws.current = d; save(); emit(); return scrollEnd() }
      const slot = (...types: BlockType[]) => list.find((b) => types.includes(b.type))?.text ?? ''
      const d: Doc = { id: c ? c.id : ws.seq++, day: 'היום', title: r.title || t.slice(0, 36), versions: [[slot('subject'), slot('cover'), slot('text'), slot('cta')]], msgs: [...(c?.msgs ?? []), t, r.reply], blocks: list, notes: { 1: { title: 'טיוטה ראשונה', at: Date.now() } }, answered: 1 }
      if (c) ws.data = ws.data.filter((x) => x !== c)
      ws.data.unshift(d); ws.current = d; ws.phone = ws.view = false; ws.layout = 'split'
    } else {
      const d = c!; d.msgs.push(shown, r.reply); delete d.answered
      if (list && JSON.stringify(list) !== JSON.stringify(blocks())) { writeVersion(list, 'עדכון בשיחה', snapshot()); d.answered = d.versions.length; if (only !== undefined) ws.updated = only }
      bumpDoc(); highlight()
    }
    ws.doneMsg = ws.current!.msgs.length - 1; save(); emit(); scrollEnd()
  } catch (e) {
    if (gone()) { if (me === run && ws.asking) { ws.asking = null; ws.drafts[key] ??= t; emit() } return }
    if (wait) ws.job = null; ws.asking = null; ws.drafts[key] ??= t; emit()
    if (away(e)) signOut(); else toast((e as Error).message)
  }
}
/** The words come from Laiby; looks, files and pictures stay with the blocks they belong to. */
export function withLooks(mail: { type: BlockType; text: string; from?: number }[], base: Block[]): Block[] {
  return mail.map((b): Block => {
    const was = b.from === undefined ? undefined : base[b.from]
    if (was) { if (was.type === 'html' || was.text === b.text) return structuredClone(was); const { rich: _, plain: __, ...look } = structuredClone(was); return { ...look, text: b.text } }
    if (b.type === 'cover') return { type: 'cover', text: b.text, caption: brand.mark, photo: true }
    return b.type === 'footer' ? { type: 'footer', text: b.text } : { type: b.type, text: b.text }
  })
}

/* Generation */
const delay = (n: number) => new Promise((r) => setTimeout(r, n))
async function workWait(token: Job, ms: number) { let e = 0; while (e < ms && ws.job === token) { await delay(40); if (!token.paused) e += 40 } }
export function stopWork(reset: boolean) {
  const old = ws.job
  if (!old) return
  ws.job = null
  if (old.live) run++
  if (old.waiting) ws.drafts[draftKey()] = old.d.msgs.at(-2)!
  if (reset) { emit(); if (old.waiting) $('textarea')?.focus() }
}
export async function produce(d: Doc) {
  leaveEditor(); ws.zoom = 100; ws.overlay = false; ws.editIndex = -1; ws.doneMsg = -1; ws.slash = -1; ws.target = null
  closeDialog(); closePop(); stopWork(false)
  const prev = ws.current, token: Job = { d, waiting: true, since: 0, delay: 0, start: 0, progress: 0, status: 'מתכננת את המבנה…' }
  ws.job = token
  if (!calm.matches) {
    emit(); await workWait(token, 890)
    if (ws.job !== token) return
    token.status = d.kind === 'flow' ? 'מסדרת את שלבי התהליך…' : d.kind === 'form' ? 'מכינה את שדות הטופס…' : 'מנסחת כותרת ופתיחה…'
    emit(); await workWait(token, 790)
    if (ws.job !== token) return
  }
  if (d.replay) { delete d.replay; ws.data = ws.data.filter((x) => x.id !== d.id) }
  else if (prev?.kind === 'talk') { d.msgs = [...prev.msgs, ...d.msgs]; ws.data = ws.data.filter((x) => x !== prev); d.id = prev.id }
  token.waiting = false
  ws.data.unshift(d); ws.current = d
  ;(d.notes ??= {})[1] ??= { title: 'טיוטה ראשונה', at: Date.now() }
  save(); ws.phone = ws.view = false; ws.layout = 'split'
  if (calm.matches) { ws.job = null; emit(); return scrollEnd() }
  token.start = performance.now(); emit(); scrollEnd()
  while (ws.job === token) {
    if (token.paused) { await delay(50); continue }
    token.progress = Math.min(1, (performance.now() - token.start - token.delay) / (d.kind === 'flow' ? 2900 : 2450))
    emit()
    if (token.progress === 1) break
    await delay(26)
  }
  if (ws.job !== token) return
  ws.job = null; ws.doneMsg = d.msgs.length - 1; emit(); scrollEnd()
}
export function pauseWork() { const j = ws.job; if (j?.live) return stopWork(true); if (j && !j.paused) { j.paused = true; j.since = performance.now(); emit() } }
/** Returns a hint when the scripted agent cannot apply the instruction. */
export function continueWork(t: string): string | void {
  const token = ws.job
  if (!token?.paused) return
  const d = token.d, v = d.versions.at(-1)!
  if (t) {
    let slot = 1, value = t.replace(/^(?:כתבי במקום|כותרת|שני ל|כתוב במקום|כותרת חדשה|נושא)\s*[:־-]?\s*/, '')
    if (/קצר/.test(t)) { slot = d.kind === 'form' ? 1 : 2; value = d.kind === 'flow' ? 'יום אחד' : v[slot].split('. ')[0].replace(/\.$/, '') + '.' }
    else if (d.kind === 'flow' && /ימים|יום|המתנ/.test(t)) { slot = 2; value = t.match(/יומיים|יום אחד|(?:\d+|שלושה|ארבעה) ימים/)?.[0] || 'שלושה ימים' }
    else if (d.kind === 'form') slot = /כפתור/.test(t) ? 3 : 0
    else if (!d.kind && /^נושא/.test(t)) slot = 0
    if (value === t && !/^(?:כותרת|נושא|כתבי במקום|שני ל|כתוב במקום)/.test(t) && !(/קצר/.test(t) || (d.kind === 'flow' && slot === 2))) return 'בדמו אפשר לכתוב ״כותרת:״ ואז את הטקסט הרצוי, או להמשיך ללא הנחיה.'
    v[slot] = value
    if (d.blocks) for (const b of d.blocks) if (b.slot === slot) b.text = value
    d.msgs.splice(-1, 0, 'עצרתי את היצירה לבקשתך.', t)
    if (!token.waiting) { ws.job = null; d.replay = true; void produce(d); return }
  }
  token.delay += performance.now() - token.since; token.paused = false; emit()
}

/* Block editing */
export function record() { ws.current!.pending ??= snapshot(); ws.past.push(snapshot()); if (ws.past.length > 35) ws.past.shift(); ws.next = []; ws.typing = false }
const revealPicked = () => $('.canvas .picked')?.scrollIntoView({ block: 'nearest' })
function redraw(reveal = false) { ws.formatOpen = ws.shelfOpen = false; ws.updated = -1; emit(); if (reveal) revealPicked() }
export function reverse(redo = false) {
  ws.codeBlock = null
  const from = redo ? ws.next : ws.past
  if (!from.length) return
  ;(redo ? ws.past : ws.next).push(snapshot())
  ws.current!.blocks = from.pop(); ws.ix = Math.min(ws.ix, blocks().length - 1); ws.typing = false; save(); redraw()
}
export function edit(n = 0) {
  ws.target = null; closeDialog()
  if (ws.current?.kind === 'talk') return dialogs.types()
  if (ws.job) stopWork(false)
  if (ws.layout === 'solo' || (innerWidth <= 850 && !ws.view)) { ws.layout = 'split'; ws.view = innerWidth <= 850 }
  if (!editing()) { ws.ed = ws.current!.id; ws.past = []; ws.next = []; ws.typing = false }
  ws.ix = Math.max(0, Math.min(n, blocks().length - 1)); redraw(true)
}
export function finishEdit() { checkpoint(); leaveEditor(); save(); emit() }
export function pick(n: number, prop?: string) {
  ws.shelfOpen = false
  if (ws.job) return
  if (!editing()) {
    edit(n)
    const t = prop && $('.picked [data-prop="' + prop + '"]')
    if (t) { t.focus(); getSelection()!.selectAllChildren(t); getSelection()!.collapseToEnd() }
    return
  }
  if (n === ws.ix) return emit()
  ws.codeBlock = null; ws.ix = n; ws.typing = false; ws.formatOpen = false; emit()
}
export function typeIn(n: number, key: 'text' | 'caption', value: string) { if (!ws.typing) { record(); ws.typing = true } blocks()[n][key] = value.replace(/\n$/, ''); save(); emit() }
export function saveRich(el: HTMLElement, n: number) {
  if (!ws.typing) { record(); ws.typing = true }
  const b = blocks()[n]
  b.text = b.plain = el.innerText; b.rich = cleaned(el.innerHTML); save(); emit()
}
export const richValue = (b: Block) => (b.rich && b.plain === b.text ? cleaned(b.rich) : null)
export function writeMarkup(n: number, value: string) { if (!ws.typing) { record(); ws.typing = true } blocks()[n].text = value; save(); emit() }
export function endTyping() { ws.typing = false }
export function moveBlock(by: number) {
  const a = blocks(), j = ws.ix + by
  if (j < 0 || j >= a.length) return toast('זהו קצה הרשימה')
  record(); a.splice(j, 0, a.splice(ws.ix, 1)[0]); ws.ix = j; save(); redraw(true)
}
export function duplicateBlock() { ws.codeBlock = null; record(); const b = structuredClone(blocks()[ws.ix]); delete b.slot; blocks().splice(++ws.ix, 0, b); save(); redraw(true) }
export function deleteBlock() {
  ws.codeBlock = null
  if (blocks().length < 2) return toast('יש להשאיר לפחות אלמנט אחד')
  record(); blocks().splice(ws.ix, 1); ws.ix = Math.min(ws.ix, blocks().length - 1); save(); redraw(true)
}
export function insertBlock(type: BlockType, extra: Partial<Block> = {}) {
  ws.codeBlock = null
  const text = ({ field: 'שם מלא', button: 'לפרטים נוספים', text: 'כתבו כאן את הטקסט', pause: 'יום אחד', send: 'מייל חדש', picture: '', submit: 'הרשמה' } as Partial<Record<BlockType, string>>)[type] ?? NAMES[type]
  const b: Block = { type, text, ...extra }
  if (ws.current!.kind === 'flow') b.caption = type === 'pause' ? 'המתנה של' : NAMES[type]
  record(); blocks().splice(++ws.ix, 0, b); save(); redraw(true)
  if (type === 'text') { const el = $('.picked .rich')!; el.focus({ preventScroll: true }); getSelection()!.selectAllChildren(el); ws.formatOpen = true; emit() }
}
export function setBlock(n: number, b: Block) { record(); blocks()[n] = b; save() }
export function editChosen() {
  const b = blocks()[ws.ix]
  if (b.type === 'html') {
    ws.typing = false
    if (!isSimpleHtml(b.text)) { if (ws.codeBlock !== b) sourceMode(); else focusCode(); return }
    ws.codeBlock = null; record(); b.type = b.fromType || 'text'; b.rich = cleaned(b.text)
    const t = document.createElement('template'); t.innerHTML = b.text
    b.text = b.plain = t.content.textContent ?? ''; save(); redraw(true)
    b.text = b.plain = $('.picked .rich')!.innerText; save()
    ws.formatOpen = true; return emit()
  }
  if (!isRich(b)) return dialogs.settings()
  ws.formatOpen = !ws.formatOpen; emit()
  if (ws.formatOpen) { const el = $('.picked .rich'); if (document.activeElement !== el) el?.focus({ preventScroll: true }); keepVisible() }
}
export function sourceMode() {
  const b = blocks()[ws.ix]
  ws.typing = false
  if (ws.codeBlock === b) { ws.codeBlock = null; return redraw(true) }
  if (b.type !== 'html') { record(); b.fromType = b.type; b.text = cleaned($('.picked .rich')!.innerHTML); b.type = 'html'; save() }
  ws.codeBlock = b; redraw(true); focusCode()
}
export function focusCode() { const t = $<HTMLTextAreaElement>('.picked .htmlInput'); if (t) { t.focus({ preventScroll: true }); t.select(); keepVisible() } }
export function keepVisible() {
  const unit = $('.unit.picked'), canvas = $('.art .canvas'), tools = $('.localTools')
  if (!unit || !tools || !canvas) return
  const gap = unit.getBoundingClientRect().top - canvas.getBoundingClientRect().top
  if (gap < tools.offsetHeight + 10) canvas.scrollTop += gap - tools.offsetHeight - 10
}
export function toggleShelf() { ws.shelfOpen = !ws.shelfOpen; emit(); if (ws.shelfOpen) $('#blockShelf button')?.focus({ preventScroll: true }) }

/* Asking Laiby about one block */
export function askBlock() {
  checkpoint(); ws.target = blocks()[ws.ix]; delete ws.quoted[ws.current!.id]; leaveEditor(); ws.view = false; ws.layout = 'split'; save(); emit(); scrollEnd()
  $('.composer textarea')?.focus()
}
export function targetOptions(b = ws.target!): string[] {
  if (b.type === 'pause') return ['יום אחד', 'יומיים', 'שלושה ימים']
  if (b.type === 'rule') return ['קו ירוק', 'קו ליים', 'הגדילי מרווח']
  if (b.type === 'gap' || b.type === 'html') return ['הגדילי מרווח', 'הקטיני מרווח']
  if (b.type === 'picture') return ['רוחב 70%', 'רוחב 100%', 'מרכזי']
  if (b.type === 'field') return ['שדה חובה', 'שדה רשות', 'הדגישי']
  if (['submit', 'button', 'cta'].includes(b.type)) return ['כתבי במקום: אשמח להצטרף', 'מרכזי', 'רקע ליים']
  return ['קצרי', 'הדגישי', 'מרכזי']
}
export function cancelTarget() { ws.target = null; emit() }
/** Pure: applies one scripted instruction to a block. Returns null when it is not understood. */
export function applyInstruction(block: Block, t: string): Block | null {
  const b = structuredClone(block), text = b.text || '', r = t.match(/^(?:כתבי במקום|כתוב במקום|החליפי ל|שני ל|החלף ל|טקסט חדש|כתבי|שנה ל)\s*[:־-]?\s*(.+)$/s)
  if (r) { b.text = r[1].trim(); delete b.rich; delete b.plain }
  else if (/מרווח/.test(t)) { const k = b.type === 'gap' ? 'height' : 'pad'; b[k] = Math.min(90, Math.max(2, (b[k] ?? 18) + (/הקט/.test(t) ? -8 : 8))) }
  else if (b.type === 'pause' && /יום|ימים/.test(t)) b.text = t.replace(/^.*?(?=יום אחד|יומיים|שלושה ימים|\d+ ימים)/, '')
  else if (/רוחב/.test(t) && /\d+/.test(t)) b.width = Math.max(10, Math.min(100, +t.match(/\d+/)![0]))
  else if (/חובה|רשות/.test(t)) b.required = t.includes('חובה')
  else if (/ליים|ירוק/.test(t)) { const lime = t.includes('ליים'); if (b.type === 'rule') b.fg = lime ? '#dcfa47' : '#003e35'; else { b.bg = lime ? '#dcfa47' : '#003e35'; b.fg = lime ? '#003e35' : '#ffffff'; if (b.type === 'cover') { b.photo = false; delete b.src } } }
  else if (/מרכז/.test(t)) b.align = 'center'
  else if (/הדג|מודגש/.test(t)) b.bold = true
  else if (/קצר/.test(t) && b.type !== 'html') { const w = text.trim().split(/\s+/); b.text = w.slice(0, Math.max(1, Math.floor(w.length * .6))).join(' ').replace(/[,.:!?]+$/, '') + '.'; delete b.rich; delete b.plain }
  else return null
  return b
}
/** A colour, a size or exact words are done here at once. Everything else about a block is a request to Laiby. */
const applyLook = (b: Block, t: string) => { const r = applyInstruction(b, t); return !!r && (r.text === b.text || /^(?:כתבי במקום|כתוב במקום|טקסט חדש)\s*:/.test(t)) }
export function targetChange(t: string) {
  const c = ws.current!, target = ws.target!, j = blocks().indexOf(target)
  if (j < 0) { cancelTarget(); return toast('בחרי שוב את הבלוק') }
  if (real() && !c.kind && ['subject', 'cover', 'heading', 'text', 'cta'].includes(target.type) && !applyLook(target, t)) return void askLaiby(t, undefined, j)
  const b = applyInstruction(target, t)
  if (!b) return dialogs.targetHelp()
  if (JSON.stringify(b) === JSON.stringify(target)) return toast('השינוי כבר קיים בבלוק הזה')
  const title = (NAMES[target.type] || 'בלוק') + ' · בלוק ' + (j + 1), list = snapshot()
  list[j] = b
  writeVersion(list, 'לייבי · ' + title, snapshot()); c.msgs.push(title + '\n' + t, 'עדכנתי רק את הבלוק שבחרת. שאר התוכן נשאר כפי שהיה.')
  bumpDoc(); delete ws.drafts[c.id]; ws.target = null; leaveEditor(); ws.ix = j; ws.view = innerWidth <= 850; ws.updated = j; save(); emit(); scrollEnd()
  document.querySelectorAll('.art .unit')[j]?.scrollIntoView({ block: 'nearest' })
}

/* Favourites */
export const isFavorite = () => ws.savedItems.some((f) => f.origin === ws.current?.id)
export function storeItems(a: Favorite[]) { try { localStorage.setItem(FAV, JSON.stringify(a)); ws.savedItems = a; return true } catch { toast('אין מקום לשמירה מקומית'); return false } }
export function favoriteNow() {
  if (ws.job) return
  const c = ws.current!
  checkpoint(); save()
  if (storeItems([{ origin: c.id, title: c.title, kind: c.kind, blocks: snapshot(), v: version().slice(), num: c.versions.length }, ...ws.savedItems.filter((f) => f.origin !== c.id)])) { emit(); toast('עותק נשמר במועדפים') }
}
export function copyFavorite(i: number, hands = false) {
  const f = ws.savedItems[i]
  const d: Doc = { id: ws.seq++, day: 'היום', title: f.title + ' · עותק', kind: f.kind, blocks: structuredClone(f.blocks), versions: [f.v.slice()], msgs: ['התחלה מהמועדפים · ' + f.title, 'פתחתי עותק לעריכה. התבנית שבמועדפים נשארה כפי שהייתה.'] }
  ws.data.unshift(d); save(); if (hands) { writeDoc(d.id); return edit() } openChat(d.id)
  if (innerWidth <= 850) { ws.view = true; emit() }
}
export const binned = () => bin
/** The newest stay when the device has no room for all of them. */
export function setBin(list: Binned[]) {
  let size = 0; bin = list.filter((x, i) => i < 60 && (size += JSON.stringify(x).length) < BIN_MAX)
  for (;;) { try { localStorage.setItem(BIN, JSON.stringify(bin)); break } catch { if (!bin.length) break; bin = bin.slice(0, -1) } }
}
/** A mail comes back with its own audience. One whose group is gone has none, and never widens to everyone. */
function revive(mail?: Campaign) {
  const now = db(); if (!mail || now.campaigns.some((c) => c.docId === mail.docId)) return
  const { stored: _, ...c } = mail; commit({ ...now, campaigns: [{ ...c, audience: c.audience === 'all' || now.groups.some((g) => g.id === c.audience) ? c.audience : '' }, ...now.campaigns] })
}
const bringBack = (x: Binned, at: number) => { if (ws.data.some((d) => d.id === x.doc.id)) return; ws.data.splice(Math.min(at, ws.data.length), 0, x.doc); revive(x.mail); save(); purgeDoc(x.doc.id) }
export function purgeDoc(id: number) { setBin(bin.filter((x) => x.doc.id !== id)); emit() }
export function restoreDoc(id: number) { const x = bin.find((b) => b.doc.id === id); if (x) { x.doc.day = 'היום'; bringBack(x, 0) } }
/** Takes a conversation off this screen, without keeping it. */
export function dropDoc(d: Doc) { ws.data = ws.data.filter((x) => x !== d); if (d === ws.current) openChat(undefined, location.hash.replace(/^#\/?/, '')); else emit(); save() }
export function removeDoc(d: Doc) {
  const at = ws.data.indexOf(d), mail = db().campaigns.find((c) => c.docId === d.id && c.status === 'draft'), kept: Binned = { doc: d, at: new Date().toISOString(), ...(mail ? { mail } : {}) }
  setBin([kept, ...bin.filter((x) => x.doc.id !== d.id)])
  ws.data = ws.data.filter((x) => x !== d)
  if (d === ws.current) openChat(undefined, location.hash.replace(/^#\/?/, '')); else { save(); emit() }
  save()
  return () => bringBack(kept, at)
}

/* Keyboard: undo and redo work in the editor and across versions. */
export function undoKeys(e: KeyboardEvent) {
  const c = ws.current, el = e.target as HTMLElement
  if (ws.job || ws.asking || !c || c.kind === 'talk' || !(e.metaKey || e.ctrlKey) || !['KeyZ', 'KeyY'].includes(e.code)) return
  if (el.closest('input,textarea,[contenteditable]') && !el.closest('.art')) return
  const redo = e.shiftKey || e.code === 'KeyY'
  if (editing()) { if ((redo ? ws.next : ws.past).length) { e.preventDefault(); reverse(redo) } return }
  if (el.closest('textarea,input')) return
  const n = c.versions.length
  if (!c.undoStack || c.undoStack.n !== n) c.undoStack = { n, at: n, limit: n }
  const s = c.undoStack, to = s.at + (redo ? 1 : -1)
  if (to < 1 || to > s.limit) return
  e.preventDefault(); restoreVersion(to); s.n = c.versions.length; s.at = to
}
export type { DocKind }
