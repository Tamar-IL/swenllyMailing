/** Files and a Loom video for a message to support, or for an answer to it. A picture can also be pasted into the text. */
import { useEffect, useReducer, useRef, type ClipboardEvent } from 'react'
import { add, drop, type Box, type Rule } from '../data/attach'
import { sizeText } from '../data/files'
import { ANSWER_FILE_KINDS, TICKET_FILE_KINDS } from '../data/tickets'
import { Button, Field, Icon, IconButton } from '../ui'

/** `onEdit` is called on every change, because changed content is a new message. */
export function Attach({ box, rule, off, onEdit }: { box: Box; rule: Rule; /** While the message is leaving, nothing can be added to it. */ off?: boolean; onEdit: () => void }) {
  const input = useRef<HTMLInputElement>(null), [, tick] = useReducer((n: number) => n + 1, 0)
  useEffect(() => { box.tell = tick; return () => { if (box.tell === tick) delete box.tell } }, [box])
  return (
    <fieldset className="attach" disabled={off} aria-label="צירוף להודעה">
      {!!box.files.length && <ul>{box.files.map((f) => <li key={f.key} className={f.error ? 'bad' : undefined}><Icon name={f.error ? 'alert' : 'attachment'} /><span><bdi>{f.name}</bdi><small role={f.error ? 'alert' : undefined}>{f.error ?? (f.id ? sizeText(f.size) : 'עולה…')}</small></span><IconButton icon="x" label={'הסרת ' + f.name} onClick={() => { drop(box, f.key); onEdit() }} /></li>)}</ul>}
      {box.video !== undefined && <div className="video"><Field label="קישור לסרטון ב־Loom">{(id, d) => <input id={id} className="input" dir="ltr" type="url" inputMode="url" autoFocus={!box.video} placeholder="https://www.loom.com/share/…" value={box.video} aria-describedby={d} onChange={(e) => { box.video = e.target.value; tick(); onEdit() }} />}</Field><IconButton icon="x" label="הסרת הסרטון" onClick={() => { delete box.video; tick(); onEdit() }} /></div>}
      <div className="row"><Button cls="link" onClick={() => input.current!.click()}><Icon name="attachment" />צירוף קובץ</Button>{box.video === undefined && <Button cls="link" onClick={() => { box.video = ''; tick() }}><Icon name="link" />סרטון Loom</Button>}</div>
      <input ref={input} type="file" multiple hidden accept={(rule === 'answer' ? ANSWER_FILE_KINDS : TICKET_FILE_KINDS).map((k) => '.' + k).join(',')} onChange={(e) => { if (e.target.files?.length) { add(box, [...e.target.files], rule); onEdit() } e.target.value = '' }} />
    </fieldset>
  )
}
/** A picture that was copied goes in like a chosen file. Copied words are pasted as always. */
export const pasted = (box: Box, rule: Rule, onEdit: () => void, off = false) => (e: ClipboardEvent) => { const files = [...e.clipboardData.files]; if (off || !files.length || e.clipboardData.types.includes('text/plain')) return; e.preventDefault(); add(box, files, rule); onEdit() }
