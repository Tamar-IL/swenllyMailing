/** Writing by hand: the approved mail editor across the whole screen. Laiby waits in the bubble. */
import { useEffect, useRef } from 'react'
import { can, load, useData } from '../data/db'
import { AppShell, MenuButton } from '../shell/AppShell'
import { navigate, replaceRoute, useRoute } from '../shell/router'
import { Button, IconButton, SkeletonRows, Signature, StateMessage } from '../ui'
import { Artifact } from '../workspace/Artifact'
import { rename } from '../workspace/dialogs'
import { useKeys } from '../workspace/Workspace'
import { checkpoint, edit, save, useWorkspace, writeDoc, ws } from '../workspace/store'
import { plan, send, useDrafts } from './Campaigns'
import { LoadError } from './frame'

export function Write() {
  const { status, db } = useData(), s = useWorkspace(), { id } = useRoute(), waiting = !!s.job?.waiting, cur = s.current, doc = s.data.find((d) => String(d.id) === id)
  useDrafts(); useKeys()
  // The address says which mail is open, and a mail Laiby has just written gets an address of its own.
  useEffect(() => { if (doc) { if (ws.current !== doc && !ws.job) { writeDoc(doc.id); edit() } } }, [id])
  useEffect(() => { if (cur && !waiting && !cur.kind && String(cur.id) !== id && (s.job || !doc)) replaceRoute('write/' + cur.id) }, [cur?.id, waiting, s.job])
  useEffect(() => { if (cur?.kind && s.job && !waiting) navigate(''); else if (!id && !cur && !s.job) replaceRoute('templates') }, [cur?.id, waiting, s.job]) // a form or a flow is made in the workspace; a stopped request has nothing to show
  useEffect(() => () => { if (ws.current?.pending) checkpoint(); save() }, [])
  const c = db.campaigns.find((x) => x.docId === cur?.id), was = useRef(c?.status)
  useEffect(() => { if (was.current === 'draft' && c && c.status !== 'draft') navigate('campaigns/' + c.id); was.current = c?.status }, [c?.id, c?.status])
  const settle = () => { if (ws.current?.pending) checkpoint(); save() }
  const open = cur && !waiting && !cur.kind && String(cur.id) === id
  return (
    <AppShell cls="view writing">
      <div className="pair">
        {open ? <Artifact hands={{
          head: <><MenuButton /><IconButton icon="back" label="חזרה לדיוורים" onClick={() => navigate('campaigns')} /><button type="button" className="docName" data-tip="שינוי שם" onClick={() => rename(cur)}>{cur.title}</button></>,
          tail: c && can('send') && (c.status === 'draft' || c.status === 'scheduled') ? <span className="row goes"><Button cls="line" icon="schedule" onClick={() => { settle(); plan(c) }}>{c.status === 'scheduled' ? 'שינוי המועד' : 'תזמון'}</Button>{c.status === 'draft' && <Button cls="dark" onClick={() => { settle(); send(c) }}>שליחה</Button>}</span> : null,
        }} /> : (
          <section className="art writingWait"><header><div className="row"><MenuButton /><IconButton icon="back" label="חזרה לדיוורים" onClick={() => navigate('campaigns')} /></div></header>
            {status === 'error' ? <LoadError retry={load} /> : waiting ? <div className="state" role="status"><Signature /><b>{s.job!.paused ? 'ממתינה להמשך' : s.job!.status}</b></div> : id && !doc ? <StateMessage icon="mail" title="המייל לא נמצא" action={<Button cls="line" onClick={() => navigate('templates')}>דיוור חדש</Button>}>ייתכן שהוא נמחק, או שנכתב בדפדפן אחר.</StateMessage> : <SkeletonRows rows={5} />}
          </section>
        )}
      </div>
    </AppShell>
  )
}
