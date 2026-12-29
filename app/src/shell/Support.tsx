/** A message to the people who run Laiby. It opens from both menus and from the bubble; it becomes a ticket on their screen, and the answer comes by mail. */
import { useState } from 'react'
import { api, connected } from '../data/api'
import { empty, idsOf, waitsFor, withVideo, type Box } from '../data/attach'
import { db, newId } from '../data/db'
import { draft, supportError, SUPPORT_MAX, write } from '../data/support'
import { Button, closeDialog, Field, openDialog, toast } from '../ui'
import { Attach, pasted } from './Attach'

const box: Box = { files: [] }

export const openSupport = () => openDialog({ title: 'הודעה לתמיכה', body: <Support page={location.hash.slice(2).split(/[/?]/)[0] || 'workspace'} /> })

function Support({ page }: { page: string }) {
  const [text, set] = useState(draft.text), [error, setError] = useState<string>(), [busy, setBusy] = useState(false), owner = db().studio.owner
  const send = async () => {
    const all = withVideo(text, box), bad = supportError(text) ?? waitsFor(box) ?? supportError(all); if (bad) return setError(bad)
    setBusy(true); setError(undefined)
    try { await api.support({ id: draft.id, text: all, page, files: idsOf(box) }); write(draft, '', () => ''); empty(box); closeDialog(); toast('ההודעה נשלחה לתמיכה') } catch (e) { setError((e as Error).message); setBusy(false) }
  }
  const edited = () => { draft.id = newId('m'); setError(undefined) }
  return (
    <form className="support" onSubmit={(e) => { e.preventDefault(); if (!busy && connected) void send() }}>
      <p>{!connected ? 'זו הדגמה, ולכן ההודעה לא תישלח. במערכת המחוברת התשובה חוזרת במייל.' : owner ? <>התשובה תגיע אל <bdi dir="ltr">{owner}</bdi></> : 'התשובה תגיע במייל.'}</p>
      <Field label="מה קרה, או מה חסר?" error={error}>{(id, d) => <textarea id={id} data-autofocus="" maxLength={SUPPORT_MAX} value={text} aria-invalid={!!error} aria-describedby={d} onChange={(e) => { set(e.target.value); setError(undefined); write(draft, e.target.value, () => newId('m')) }} onPaste={pasted(box, 'ask', edited, busy)} />}</Field>
      <Attach box={box} rule="ask" off={busy} onEdit={edited} />
      <div className="row"><Button type="submit" cls="dark" disabled={busy || !connected}>{busy ? 'שולחים' : 'שליחה'}</Button><Button onClick={closeDialog}>ביטול</Button></div>
    </form>
  )
}
