/** Thirty days to change one's mind: everything that was deleted, in one list, with one button that puts it back. */
import { useState } from 'react'
import { connected } from '../data/api'
import { act, can, useData, load } from '../data/db'
import type { Action } from '../data/actions'
import * as ops from '../data/ops'
import { daysLeft, daysText, KEEP_DAYS, removals, type Trashed } from '../data/trash'
import { sizeText } from '../data/files'
import { navigate } from '../shell/router'
import { Button, confirmDialog, Icon, IconButton, openMenu, SkeletonRows, StateMessage, Tabs, toast, type IconName } from '../ui'
import { binned, purgeDoc, restoreDoc, useWorkspace } from '../workspace/store'
import { ListFrame, LoadError, rowKeys, When } from './frame'

type Kind = Trashed['kind'] | 'people' | 'doc'
type Row = { key: string; kind: Kind; title: string; note: string; at: string; by?: string; restore?: () => string | undefined | void; purge?: () => string | undefined | void; purgeText?: string }
const KINDS: Record<Kind | 'all', string> = { all: 'הכול', people: 'מנויים', doc: connected ? 'שיחות' : 'טיוטות ושיחות', group: 'קבוצות', file: 'קבצים', held: 'פניות', field: 'שדות', draft: 'טיוטות' }
const ONE: Record<Kind, string> = { people: 'מנויים', doc: 'טיוטה', group: 'קבוצה', file: 'קובץ', held: 'פנייה להצטרפות', field: 'שדה', draft: 'טיוטה' }, ICON: Record<Kind, IconName> = { people: 'contacts', doc: 'draft', group: 'tag', file: 'attachment', held: 'envelope', field: 'columns', draft: 'draft' }
const BACK: Record<Trashed['kind'], { need: 'groups' | 'files' | 'people' | 'write'; back: 'restoreDraft' | 'restoreGroup' | 'restoreFile' | 'recall' | 'restoreField'; gone: 'purgeDraft' | 'purgeGroup' | 'purgeFile' | 'purgeHeld' | 'purgeField'; text: string }> = {
  draft: { need: 'write', back: 'restoreDraft', gone: 'purgeDraft', text: 'גם הגרסאות הקודמות שלה יימחקו.' },
  group: { need: 'groups', back: 'restoreGroup', gone: 'purgeGroup', text: 'המנויים יישארו ברשימה, אבל השיוך שלהם לקבוצה יימחק.' },
  file: { need: 'files', back: 'restoreFile', gone: 'purgeFile', text: 'מי שיבקשו אותו מדיוור שכבר נשלח יקבלו הודעה שהקובץ אינו זמין.' },
  field: { need: 'people', back: 'restoreField', gone: 'purgeField', text: 'גם מה שנרשם בשדה הזה אצל כל המנויים יימחק.' },
  held: { need: 'people', back: 'recall', gone: 'purgeHeld', text: 'התוכן והשם יימחקו. הכתובת נשארת ביומן הפעילות.' },
}
let view: Kind | 'all' = 'all'

export function Trash() {
  const { status, db } = useData(), [tab, setTab] = useState(view); useWorkspace()
  const ready = status === 'ready', rows: Row[] = !ready ? [] : [
    ...(db.trash ?? []).filter((t) => daysLeft(t.at) > 0).map((t): Row => { const k = BACK[t.kind], mine = can(k.need); return { key: t.kind + t.id, kind: t.kind, title: t.title, at: t.at, by: t.by, note: t.size == null ? '' : t.kind === 'group' ? ops.num(t.size) + ' מנויים' : sizeText(t.size), ...(mine ? { restore: () => act({ do: k.back, id: t.id } as Action), purge: () => act({ do: k.gone, id: t.id } as Action), purgeText: k.text } : {}) } }),
    ...removals(db).map(({ at, people }): Row => ({ key: at, kind: 'people', title: people.length === 1 ? people[0].name || people[0].email : `${ops.num(people.length)} מנויים שהוסרו`, note: people.length === 1 && people[0].name ? people[0].email : '', at, by: people[0].edited?.by, ...(can('people') ? { restore: () => act({ do: 'restore', ids: people.map((p) => p.id) }) } : {}) })),
    ...binned().map(({ doc, at }): Row => ({ key: 'doc' + doc.id, kind: 'doc', title: doc.title, note: doc.kind === 'talk' ? 'שיחה' : 'במכשיר הזה', at, restore: () => { restoreDoc(doc.id) }, purge: () => purgeDoc(doc.id), purgeText: 'גם הגרסאות הקודמות שלה יימחקו.' })),
  ].sort((a, b) => b.at.localeCompare(a.at))
  const list = rows.filter((r) => tab === 'all' || r.kind === tab), kinds = (Object.keys(KINDS) as (Kind | 'all')[]).filter((k) => k === 'all' || k === tab || rows.some((r) => r.kind === k)), pick = (v: string) => { view = v as typeof view; setTab(view) }
  const put = (r: Row) => { const bad = r.restore!(); toast(bad ?? (r.kind === 'people' ? 'המנויים חזרו לרשימה' : `״${r.title}״ חזר למקום`)) }
  const purge = (r: Row) => confirmDialog({ title: `למחוק את ״${r.title}״ לצמיתות?`, text: `${r.purgeText} אי אפשר לבטל את המחיקה הזאת.`, action: 'מחיקה לצמיתות', run: () => toast(r.purge!() ?? 'נמחק לצמיתות') })
  return (
    <ListFrame title="סל מחזור">
      {status !== 'error' && <div className="toolbar"><Tabs label="מה נמחק" value={tab} onChange={pick} items={kinds.map((value) => ({ value, label: KINDS[value], count: ready ? rows.filter((r) => value === 'all' || r.kind === value).length : undefined }))} /></div>}
      <div className="scroll" data-scroll="" key={status}>
        {status === 'error' ? <LoadError retry={load} /> : !ready ? <SkeletonRows rows={6} /> : !list.length
          ? <StateMessage icon="trash" title="הסל ריק">מה שנמחק נשמר כאן {KEEP_DAYS} יום, ואפשר להחזיר אותו בלחיצה.</StateMessage>
          : <><p className="quiet filesLead">הכול נשמר {KEEP_DAYS} יום ואז נמחק לצמיתות. מי שביקשו הסרה לא מופיעים כאן: רק מייל חדש מהם יחזיר אותם.</p>
            <div className="table bin" role="table" aria-label="מה שנמחק" onKeyDown={rowKeys}>
              <div className="tr head" role="row"><span role="columnheader" className="cName">מה נמחק</span><span role="columnheader" className="cDate">מתי</span><span role="columnheader" className="cMail">על ידי</span><span role="columnheader" className="cLeft">נשאר</span><span role="columnheader" className="cBack"><span className="visuallyHidden">פעולות</span></span></div>
              {list.map((r) => (
                <div key={r.key} role="row" className="tr">
                  <span role="cell" className="cName"><span className="logMark" aria-hidden="true"><Icon name={ICON[r.kind]} /></span><span><b><bdi>{r.title}</bdi></b><small>{[r.kind === 'doc' || (r.kind === 'people' && r.note) ? '' : ONE[r.kind], r.note].filter(Boolean).join(' · ') || ONE[r.kind]}</small></span></span>
                  <span role="cell" className="cDate"><When at={r.at} /></span><span role="cell" className="cMail">{(r.by && db.names?.[r.by]) || ''}</span><span role="cell" className="cLeft">{daysText(daysLeft(r.at))}</span>
                  <span role="cell" className="cBack">{r.restore && <Button cls="line" aria-label={`שחזור ${r.title}`} onClick={() => put(r)}>שחזור</Button>}{r.purge && <IconButton icon="dots" cls="dots" label={`אפשרויות ל${r.title}`} aria-haspopup="menu" onClick={(e) => openMenu(e.currentTarget, [{ icon: 'trash', label: 'מחיקה לצמיתות', danger: true, run: () => purge(r) }])} />}</span>
                </div>))}
            </div>
            {tab === 'people' && <Button cls="link start" onClick={() => navigate('subscribers')}>לרשימת המנויים</Button>}</>}
      </div>
    </ListFrame>
  )
}
