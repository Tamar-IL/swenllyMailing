import { byLaiby } from '../shell/router'
import { useEffect, useLayoutEffect } from 'react'
import { when } from '../data/calendar'
import { hasEdits } from '../data/content'
import { useData } from '../data/db'
import { REFERENCE } from '../shell/AppShell'
import { navigate } from '../shell/router'
import { onLayout, refreshSoon } from '../ui/behaviors'
import { Button, Icon, IconButton } from '../ui/core'
import { toast } from '../ui/overlay'
import { askSubject } from '../data/files'
import { BlockView } from './Blocks'
import { pickFile } from './files'
import { historyOpen, linkDialog, settings, testOpen } from './dialogs'
import { GLYPH, isRich, labelFor, NAMES, readImage, type BlockType, type Doc } from './model'
import { askBlock, blocks, keeper, deleteBlock, duplicateBlock, edit, editChosen, editing, emit, favoriteNow, finishEdit, insertBlock, isFavorite, moveBlock, panel, reverse, save, saveRich, sourceMode, toggleShelf, useWorkspace, ws } from './store'

const $ = (s: string) => document.querySelector<HTMLElement>(s)

/** The toolbar follows the picked block and never leaves the canvas. */
function positionTools() {
  const tool = $('.localTools'), u = $('.unit.picked'), a = $('.art'), c = $('.art .canvas')
  if (!tool || !u || !a || !c) return
  const r = u.getBoundingClientRect(), base = a.getBoundingClientRect(), v = c.getBoundingClientRect()
  tool.hidden = r.bottom <= v.top || r.top >= v.bottom || !v.width
  if (tool.hidden) return
  const x = Math.min(v.right - tool.offsetWidth - 8, Math.max(v.left + 8, r.right - tool.offsetWidth - 5)), y = Math.max(v.top + 3, r.top - tool.offsetHeight - 3)
  tool.style.left = x - base.left + 'px'; tool.style.top = y - base.top + 'px'
  const shelf = $('#blockShelf')
  if (shelf) {
    const anchor = $('.addBtn')!.getBoundingClientRect()
    shelf.style.left = Math.max(5, Math.min(base.width - shelf.offsetWidth - 5, anchor.left - base.left)) + 'px'
    shelf.style.top = (y + tool.offsetHeight + shelf.offsetHeight + 8 > v.bottom ? Math.max(v.top, y - shelf.offsetHeight - 5) : y + tool.offsetHeight + 5) - base.top + 'px'
  }
}

/** Says when this conversation's mail is already scheduled or sent, and leads to it. */
function MailState({ doc, children, first }: { doc: Doc; children: React.ReactNode; /** Something about the saving matters more. */ first?: boolean }) {
  const c = useData().db.campaigns.find((x) => x.docId === doc.id)
  if (REFERENCE || !c || c.status === 'draft' || !ws.storageOK || first) return children
  const text = c.status === 'scheduled' ? (hasEdits(c) ? 'השינויים לא נכנסו לדיוור המתוזמן' : `מתוזמן: ${when(c.at!, true)}`) : c.status === 'sent' ? `נשלח: ${when(c.at!)}` : 'בשליחה'
  return <button type="button" className="saveMark mailState" onClick={() => navigate('campaigns/' + c.id)}>{text}</button>
}

export function format(cmd: string) {
  const el = $('.picked .rich'), s = getSelection()!
  if (!el) return
  if (!el.contains(s.anchorNode)) { el.focus(); s.selectAllChildren(el) }
  if (cmd === 'justifyCenter') cmd = document.queryCommandState('justifyCenter') ? 'justifyRight' : 'justifyCenter'
  if (cmd === 'createLink') {
    const range = s.getRangeAt(0).cloneRange()
    return linkDialog((url) => {
      el.focus(); s.removeAllRanges(); s.addRange(range); ws.typing = false
      if (range.collapsed) { const a = document.createElement('a'); a.href = url; a.textContent = url; document.execCommand('insertHTML', false, a.outerHTML) } else document.execCommand('createLink', false, url)
      saveRich(el, ws.ix)
    })
  }
  ws.typing = false; document.execCommand(cmd, false); saveRich(el, ws.ix)
}

function dragBlock(e: React.PointerEvent<HTMLButtonElement>) {
  e.preventDefault()
  const g = e.currentTarget, c = $('.art .canvas')!, from = ws.ix
  let t = from
  g.setPointerCapture(e.pointerId)
  const clear = () => document.querySelectorAll('.drop,.dropAfter').forEach((x) => x.classList.remove('drop', 'dropAfter'))
  g.onpointermove = (p) => {
    const v = c.getBoundingClientRect()
    if (p.clientY < v.top + 30) c.scrollTop -= 13
    if (p.clientY > v.bottom - 30) c.scrollTop += 13
    const all = [...c.querySelectorAll('.unit')]
    let j = all.findIndex((a) => { const r = a.getBoundingClientRect(); return p.clientY < r.top + r.height / 2 })
    if (j < 0) j = all.length
    clear(); t = j > from ? j - 1 : j
    if (t !== from) all[t].classList.add(t > from ? 'dropAfter' : 'drop')
  }
  g.onpointercancel = () => { clear(); g.onpointermove = null }
  g.onpointerup = () => { clear(); g.onpointermove = null; if (t !== from) moveBlock(t - from) }
}

function insertImage() {
  const picker = document.createElement('input'), doc = ws.current, anchor = blocks()[ws.ix]
  picker.type = 'file'; picker.accept = 'image/jpeg,image/png,image/webp'
  picker.onchange = async () => {
    const f = picker.files?.[0]
    if (!f) return
    try {
      const src = await readImage(f)
      if (ws.current !== doc || !editing() || !blocks().includes(anchor)) return
      ws.ix = blocks().indexOf(anchor); insertBlock('picture', { src, width: 75 })
    } catch { toast('בחרי PNG, JPG או WebP עד 4.5MB') }
  }
  picker.click()
}

function insertFile() {
  const doc = ws.current, anchor = blocks()[ws.ix]
  pickFile((f) => { if (ws.current !== doc || !editing() || !blocks().includes(anchor)) return; ws.ix = blocks().indexOf(anchor); insertBlock('file', { text: askSubject(f.title), file: f.id, caption: f.title }) })
}

function BlockTools() {
  const b = blocks()[ws.ix], rich = isRich(b), shelf: BlockType[] = ws.current!.kind === 'flow' ? ['trigger', 'send', 'pause', 'tag', 'notify', 'end'] : REFERENCE ? ['text', 'button', 'picture', 'rule'] : ['text', 'button', 'file', 'picture', 'rule']
  const f = (cmd: string, title: string, label: React.ReactNode) => <button type="button" aria-label={title} data-tip={title} onClick={() => format(cmd)}>{label}</button>
  return <>
    <div className="localTools" role="toolbar" aria-label="פעולות בלוק" onMouseDown={(e) => e.preventDefault()}>
      <div className="toolsLine">
        <IconButton icon="handle" label="גרירה לשינוי סדר" cls="mover" onPointerDown={dragBlock} onKeyDown={(e) => { if (['ArrowUp', 'ArrowDown'].includes(e.key)) { e.preventDefault(); moveBlock(e.key === 'ArrowUp' ? -1 : 1); $('.mover')?.focus() } }} />
        <IconButton icon="pencil" label="עריכה" onClick={editChosen} />
        <IconButton icon="copy" label="שכפול" onClick={duplicateBlock} />
        <IconButton icon="trash" label="מחיקה" cls="del" onClick={deleteBlock} />
        {(rich || b.type === 'html') && <IconButton icon="code" label={ws.codeBlock === b ? 'הצגת התוצאה' : 'קוד HTML'} cls={ws.codeBlock === b ? 'lit' : ''} onClick={sourceMode} />}
        <IconButton icon="bubble" label="בקשו מלייבי לשנות" cls="ask" onClick={() => { askBlock(); if (!byLaiby()) { ws.bubble = true; emit(); requestAnimationFrame(() => $('.laiby textarea')?.focus()) } }} />
        <i />
        <IconButton icon="plus" label="הוספת בלוק" cls="addBtn" aria-expanded={ws.shelfOpen} aria-controls="blockShelf" onClick={toggleShelf} />
      </div>
      {ws.formatOpen && rich && <div className="formatLine">{f('bold', 'מודגש', <b>B</b>)}{f('italic', 'נטוי', <em>I</em>)}{f('underline', 'קו תחתון', <u>U</u>)}{f('insertUnorderedList', 'רשימה', <Icon name="listLines" />)}{f('createLink', 'קישור', <Icon name="link" />)}{f('justifyCenter', 'יישור', <Icon name="align" />)}<IconButton icon="adjust" label="עיצוב והגדרות" onClick={settings} /></div>}
    </div>
    {ws.shelfOpen && <div id="blockShelf" aria-label="הוספת בלוק" onKeyDown={(e) => { if (!['ArrowUp', 'ArrowDown'].includes(e.key)) return; e.preventDefault(); const a = [...e.currentTarget.querySelectorAll('button')]; a[(a.indexOf(e.target as HTMLButtonElement) + (e.key === 'ArrowUp' ? -1 : 1) + a.length) % a.length].focus() }}>
      {shelf.map((t) => <Button key={t} icon={GLYPH[t]} onClick={() => { if (t === 'picture') { ws.shelfOpen = false; emit(); insertImage() } else if (t === 'file') { ws.shelfOpen = false; emit(); insertFile() } else insertBlock(t) }}>{NAMES[t]}</Button>)}
    </div>}
  </>
}

/** `hands` replaces the parts of the header that belong to the conversation, when the mail is written alone. */
export function Artifact({ hands }: { hands?: { head: React.ReactNode; tail: React.ReactNode } }) {
  const s = useWorkspace(), cur = s.current!, flow = cur.kind === 'flow', live = editing(), list = blocks(), job = s.job
  useLayoutEffect(() => { positionTools(); refreshSoon() })
  useEffect(() => onLayout(positionTools), [])
  useEffect(() => {
    const outside = (e: PointerEvent) => { if (ws.shelfOpen && !(e.target as Element).closest('#blockShelf,.addBtn')) { ws.shelfOpen = false; emit() } }
    const key = (e: KeyboardEvent) => { if (e.key === 'Escape' && ws.shelfOpen) { e.preventDefault(); e.stopImmediatePropagation(); ws.shelfOpen = false; emit(); $('.addBtn')?.focus() } }
    document.addEventListener('pointerdown', outside, true); window.addEventListener('keydown', key, true)
    return () => { document.removeEventListener('pointerdown', outside, true); window.removeEventListener('keydown', key, true) }
  }, [])
  // While Laiby writes, blocks appear in reading order and the first text block types itself.
  const parts = flow ? list.length * 2 - 1 : list.length, shown = (i: number) => !job || job.progress >= i / parts * .94
  const typed = list.findIndex((b) => b.type === 'text' && !b.rich)
  const frame = (w: boolean) => () => { ws.phone = w; emit() }
  const kept = keeper.mark?.(cur), saveWords = kept ? kept.text || <><Icon name="check" />כל השינויים נשמרו</> : s.storageOK ? <><Icon name="check" />כל השינויים נשמרו</> : 'לא נשמר · ניסיון נוסף'
  const zoom = (by: number) => () => { ws.zoom = by ? Math.max(65, Math.min(145, ws.zoom + by)) : 100; emit() }
  return (
    <div className={'art ' + (live ? 'designing' : '') + (job ? ' reveal' : '') + (s.asking ? ' waits' : '')} inert={!!s.asking}>
      <header>
        <div className="row">{hands ? hands.head : <IconButton icon="back" label="חזרה לשיחה" cls="mini" onClick={() => panel(0)} />}
          <div className="caption8">{!hands && <b>{labelFor(cur.kind)}</b>}<MailState doc={cur} first={kept?.bad}><button type="button" className={'saveMark ' + ((kept ? !kept.bad : s.storageOK) ? '' : 'fail')} data-tip={kept ? kept.tip : s.storageOK ? 'נשמר בדפדפן במכשיר הזה' : 'השינויים בזיכרון בלבד. לחצי לניסיון נוסף'} onClick={() => { save(); emit(); kept?.run() }}>{kept || s.savedOnce || !s.storageOK ? saveWords : 'טיוטה מקומית'}</button></MailState></div></div>
        <div className="row act">
          {!flow && <><IconButton icon="pc" label="מחשב" cls={s.phone ? '' : 'active'} onClick={frame(false)} /><IconButton icon="phone" label="נייד" cls={s.phone ? 'active' : ''} onClick={frame(true)} /></>}
          <IconButton icon="star" label={isFavorite() ? 'עדכון המועדף' : 'שמירה במועדפים'} cls={isFavorite() ? 'favStar on' : 'favStar'} onClick={favoriteNow} />
          {!cur.kind && <IconButton icon="envelope" label="שליחת טסט" cls="testBtn" onClick={testOpen} />}
          <IconButton icon="clock" label="היסטוריית גרסאות" cls="historyBtn" onClick={historyOpen} />
          <IconButton icon="draft" label={live ? 'סיום עריכה' : 'עריכת תוכן'} cls={live ? 'currentTool' : ''} onClick={() => (live ? finishEdit() : edit())} />
          {hands ? hands.tail : <>
          <IconButton icon={s.layout === 'focus' ? 'restore' : 'expand'} label={s.layout === 'focus' ? 'חזרה לפיצול' : 'הרחבת התוצר'} cls="wide" onClick={() => panel(s.layout === 'focus' ? 1 : 2)} />
          <IconButton icon="x" label="כיווץ התוצר" cls="wide" onClick={() => panel(0)} />
          </>}
        </div>
      </header>
      {live && <BlockTools />}
      <div className={'canvas ' + (s.phone ? 'narrow' : '') + (flow ? ' flow' : '')} key={cur.id}>
        <article className={(flow ? 'tree' : 'mail') + (s.fresh ? ' showpiece' : '')} style={flow && s.zoom !== 100 ? { zoom: s.zoom + '%' } : undefined}>
          {list.flatMap((b, i) => {
            const k = flow ? i * 2 : i, full = b.text, cut = job && i === typed ? full.slice(0, Math.ceil(full.length * Math.max(0, (job.progress - .46) * 2))) : undefined
            const cls = job && shown(k) ? 'showpiece' : s.updated === i ? 'updated' : ''
            return [
              <BlockView key={i} b={b} n={i} kind={cur.kind} live={live} picked={live && i === s.ix} cls={cls} hidden={!shown(k)} body={cut} streaming={cut != null && job!.progress < .96} />,
              flow && i < list.length - 1 && <div className={'thread' + (job && shown(k + 1) ? ' showpiece' : '')} key={'t' + i} style={shown(k + 1) ? undefined : { visibility: 'hidden' }} />,
            ]
          })}
          {cur.kind === 'form' && <small className="demoNote">הדגמה בלבד · לא נשלחים נתונים</small>}
        </article>
      </div>
      {live
        ? <div className="bar editorFoot"><div className="row"><IconButton icon="undo" label="ביטול עריכה" cls="un" disabled={!s.past.length} onClick={() => reverse()} /><IconButton icon="redo" label="ביצוע חוזר" cls="re" disabled={!s.next.length} onClick={() => reverse(true)} /></div>{cur.kind === 'form' && <IconButton icon="plus" label="הוספת שדה" cls="fieldAdd" onClick={() => insertBlock('field')}>שדה</IconButton>}<Button cls="dark" icon="check" onClick={finishEdit}>סיום עריכה</Button></div>
        : flow && <div className="bar justZoom"><div className="zoomtools"><IconButton icon="minus" label="התרחקות" onClick={zoom(-10)} /><button type="button" className="zoomval" data-tip="איפוס גודל" onClick={zoom(0)}>{s.zoom}%</button><IconButton icon="plus" label="התקרבות" onClick={zoom(10)} /></div></div>}
    </div>
  )
}
