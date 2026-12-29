/** Choosing a file for a mail, and showing what its button opens. */
import { useState } from 'react'
import { askLink, askSubject, askText, attachedText, fileAddress, FILE_KINDS, sizeText } from '../data/files'
import { db, useData } from '../data/db'
import { uploadFile } from '../data/owner'
import type { SharedFile } from '../data/files'
import { Button, Icon } from '../ui/core'
import { Dropzone } from '../ui/controls'
import { closeDialog, copyString, openDialog } from '../ui/overlay'

export const ACCEPT = FILE_KINDS.map((k) => '.' + k).join(',')
export const LIMIT_TEXT = 'PDF, Word, Excel, תמונות, הקלטות ו־ZIP, עד 4MB'
export function Upload({ id, done }: { id?: string; done: (f: SharedFile) => void }) {
  const [error, setError] = useState<string>(), [busy, setBusy] = useState('')
  const go = async (f: File) => { setError(undefined); setBusy(f.name); const r = await uploadFile(f, id); setBusy(''); if ('error' in r) setError(r.error); else done(r) }
  return busy ? <p role="status">מעלים את <bdi>{busy}</bdi>…</p> : <Dropzone accept={ACCEPT} title={id ? 'גרסה חדשה של הקובץ' : 'גוררים לכאן קובץ'} hint={LIMIT_TEXT} error={error} onFile={(f) => void go(f)} />
}
function Pick({ pick }: { pick: (f: SharedFile) => void }) {
  const files = useData().db.files, choose = (f: SharedFile) => { closeDialog(); pick(f) }
  return <>{files.length > 0 && <div className="filePick">{files.map((f) => <Button key={f.id} cls="option" icon="attachment" onClick={() => choose(f)}><span className="grow">{f.title}</span><small>{sizeText(f.size)}</small></Button>)}</div>}<Upload done={choose} /></>
}
export const pickFile = (pick: (f: SharedFile) => void) => openDialog({ title: 'איזה קובץ לשלוח?', body: <Pick pick={pick} /> })

/** The address in the mail, as it stands now. A file that was deleted has none. */
export const addressFor = (id?: string) => { const f = db().files.find((x) => x.id === id); return f && { title: f.title, size: f.size, address: fileAddress(db().studio, f.code) } }
export function showAsk(id?: string) {
  const f = addressFor(id)
  openDialog({ title: f ? 'המייל שייפתח בלחיצה' : 'הקובץ לא נמצא', body: f
    ? <><dl className="facts"><dt>אל</dt><dd><bdi dir="ltr">{f.address}</bdi></dd><dt>נושא</dt><dd>{askSubject(f.title)}</dd><dt>תוכן</dt><dd>{askText}</dd></dl><p>מי שברשימה יקבלו את הקובץ מיד. מי שלא ברשימה יתבקשו להשיב פעם אחת, ואז יקבלו אותו.</p><div className="row"><Button cls="dark" onClick={() => { location.href = askLink(f.address, f.title) }}>פתיחת המייל</Button><Button icon="copy" onClick={() => void copyString(f.address)}>העתקת הכתובת</Button></div></>
    : <p>הקובץ נמחק. אפשר לבחור קובץ אחר בהגדרות הכפתור.</p> })
}
export const FileHint = ({ id }: { id?: string }) => { const f = addressFor(id); useData(); return <small className="fileHint">{f ? <>הכפתור לא נפתח? שלחו מייל אל <bdi dir="ltr">{f.address}</bdi></> : 'הקובץ נמחק. יש לבחור קובץ אחר'}</small> }
/** A file that travels inside the mail. */
export function Attached({ id }: { id?: string }) {
  const f = addressFor(id); useData()
  return <div className="attached"><Icon name="attachment" /><div><b>{f ? attachedText(f.title) : 'הקובץ נמחק'}</b><small>{f ? <>{sizeText(f.size)} · לא הגיע? שלחו מייל אל <bdi dir="ltr">{f.address}</bdi></> : 'יש לבחור קובץ אחר'}</small></div></div>
}
