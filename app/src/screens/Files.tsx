/** Files people get by mail: one address for each file, and who received it. */
import { act, can, db as current, load, useData } from '../data/db'
import { askSubject, fileAddress, sizeText, type FileRequest, type SharedFile } from '../data/files'
import * as ops from '../data/ops'
import type { Db } from '../data/types'
import { blank } from '../data/templates'
import { navigate, useRoute } from '../shell/router'
import { Button, closeDialog, confirmDialog, copyString, IconButton, InlineEdit, openDialog, SkeletonRows, StateMessage, Status, toast, type Tone } from '../ui'
import { showAsk, Upload } from '../workspace/files'
import { byHand } from '../workspace/store'
import { ListFrame, LoadError, PanelHead, rowKeys } from './frame'

const SAID: Record<FileRequest['outcome'], [Tone, string]> = { sent: ['live', 'נשלח'], asked: ['wait', 'ממתין לתשובה'], refused: ['off', 'לא נשלח'], failed: ['bad', 'השליחה נכשלה'] }
const got = (db: Db, id: string) => db.files.find((f) => f.id === id)?.got ?? new Set(db.requests.filter((r) => r.file === id && r.outcome === 'sent').map((r) => r.email)).size
const people = (n: number) => (n === 1 ? 'נמען אחד קיבל' : `${ops.num(n)} נמענים קיבלו`)
const add = () => openDialog({ title: 'קובץ חדש', body: <Upload done={(f) => { closeDialog(); navigate('files/' + f.id) }} /> })
const replace = (f: SharedFile) => openDialog({ title: `החלפת ״${f.title}״`, body: <><p>הכתובת לא משתנה. גם מי שיבקשו אותו מדיוור ישן יקבלו את הגרסה החדשה.</p><Upload id={f.id} done={() => { closeDialog(); toast('הקובץ הוחלף') }} /></> })
const remove = (f: SharedFile) => confirmDialog({ title: `למחוק את ״${f.title}״?`, text: 'מי שיבקשו אותו מדיוור שכבר נשלח יקבלו הודעה שהקובץ אינו זמין. אי אפשר לשחזר קובץ שנמחק.', action: 'מחיקת הקובץ', run: () => { const bad = act({ do: 'deleteFile', id: f.id }, 'הקובץ נמחק'); if (bad) toast(bad); else navigate('files') } })
/** A new mail that already has the button in it. */
const write = (f: SharedFile) => { const list = blank(); list.splice(Math.max(1, list.findIndex((b) => b.type === 'footer')), 0, { type: 'file', text: askSubject(f.title), file: f.id, caption: f.title }); byHand(f.title, list) }

export function Files() {
  const { status, db } = useData(), { id } = useRoute(), ready = status === 'ready', file = ready ? db.files.find((f) => f.id === id) : undefined
  return (
    <ListFrame title="קבצים" onClose={() => navigate('files')} actions={can('files') && <Button cls="dark" icon="plus" disabled={!ready} onClick={add}><span className="wideLabel">קובץ חדש</span></Button>} detail={file && <Detail key={file.id} f={file} db={db} />}>
      <div className="scroll" data-scroll="" key={status}>
        {status === 'error' ? <LoadError retry={load} /> : !ready ? <SkeletonRows rows={6} /> : !db.files.length
          ? <StateMessage icon="attachment" title="קובץ שמגיע במייל" action={can('files') && <Button cls="line" icon="plus" onClick={add}>העלאת קובץ</Button>}>מעלים קובץ פעם אחת, ומוסיפים אותו לכל דיוור. הוא מגיע מצורף, בלי אתר ובלי הורדה.</StateMessage>
          : <><p className="quiet filesLead">הקובץ מצורף לכל מייל שמוסיפים אותו אליו. אפשר גם לשלוח אותו רק למי שמבקשים.</p><div className="table shared" role="table" aria-label="קבצים" onKeyDown={rowKeys}>
            <div className="tr head" role="row"><span role="columnheader" className="cName">קובץ</span><span role="columnheader" className="cMail">גודל</span><span role="columnheader" className="cDate">עודכן</span><span role="columnheader" className="cCount">קיבלו</span><span role="columnheader" className="cDots"><span className="visuallyHidden">העתקה</span></span></div>
            {db.files.map((f) => (
              <div key={f.id} role="row" className={'tr' + (f.id === id ? ' selected' : '')} onClick={(e) => { if (!(e.target as Element).closest('button')) navigate('files/' + f.id) }}>
                <span role="cell" className="cName"><button type="button" className="rowMain" aria-current={f.id === id || undefined} onClick={() => navigate('files/' + f.id)}>{f.title}</button></span>
                <span role="cell" className="cMail">{sizeText(f.size)}</span><span role="cell" className="cDate">{ops.when(f.updated)}</span><span role="cell" className="cCount">{ops.num(got(db, f.id))}</span>
                <span role="cell" className="cDots"><IconButton icon="copy" cls="dots plainIcon" label={`העתקת הכתובת של ${f.title}`} onClick={() => void copyString(fileAddress(current().studio, f.code))} /></span>
              </div>))}
          </div></>}
      </div>
    </ListFrame>
  )
}

function Detail({ f, db }: { f: SharedFile; db: Db }) {
  const asked = db.requests.filter((r) => r.file === f.id), address = fileAddress(db.studio, f.code)
  return (
    <section className="art detail" aria-label="פרטי הקובץ">
      <PanelHead title="פרטי הקובץ" onClose={() => navigate('files')}>{can('files') && <><IconButton icon="repeat" label="החלפת הקובץ" onClick={() => replace(f)} /><IconButton icon="trash" label="מחיקת הקובץ" onClick={() => remove(f)} /></>}</PanelHead>
      <div className="detailBody" data-scroll="">
        <div className="who"><InlineEdit cls="big groupName" fixed={!can('files')} value={f.title} label="שם הקובץ" validate={(v) => (v ? undefined : 'חסר שם לקובץ')} onSave={(title) => act({ do: 'renameFile', id: f.id, title: title.slice(0, 80) }, 'שם הקובץ עודכן', true)} /><p className="quiet"><bdi dir="ltr">{f.name}</bdi> · {sizeText(f.size)} · {ops.when(f.updated)}</p></div>
        <section>
          <h3>כתובת הקובץ</h3>
          <div className="addressLine" dir="ltr"><span>{address}</span><IconButton icon="copy" label="העתקת הכתובת" onClick={() => void copyString(address)} /></div>
          <p className="quiet">מייל לכתובת הזאת מביא את הקובץ, ולא מצרף לרשימה. <Button cls="link" onClick={() => showAsk(f.id)}>איך נראית הבקשה?</Button></p>
        </section>
        <section>
          {got(db, f.id) > 0 && <p><b>{people(got(db, f.id))}</b></p>}
          <h3>בקשות במייל</h3>
          {asked.length ? <ul className="plain requests">{asked.slice(0, 100).map((r) => { const p = db.subscribers.find((s) => s.email === r.email); return <li key={r.id}><div className="grow"><b>{p?.name || r.name || <bdi dir="ltr">{r.email}</bdi>}</b><small>{(p?.name || r.name) && <><bdi dir="ltr">{r.email}</bdi> · </>}{ops.when(r.at)}{r.reason && ` · ${r.reason}`}</small></div><Status tone={SAID[r.outcome][0]}>{SAID[r.outcome][1]}</Status></li> })}</ul> : <p className="quiet">עוד לא ביקשו את הקובץ.</p>}
        </section>
      </div>
      <div className="bar"><Button cls="dark" icon="mail" onClick={() => write(f)}>דיוור עם הקובץ</Button></div>
    </section>
  )
}
