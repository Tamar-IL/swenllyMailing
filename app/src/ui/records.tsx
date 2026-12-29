/** DNS records, each with its value ready to copy. */
import { shortName, type Line } from '../data/domain'
import { IconButton } from './core'
import { Status } from './controls'
import { copyString } from './overlay'

export function Records({ lines, domain }: { lines: Line[]; domain: string }) {
  return <div className="records">{lines.map((l, i) => (
    <div key={i} className="record"><div className="recordHead"><b>{l.type}</b><Status tone={l.ok ? 'live' : 'wait'}>{l.ok ? 'נמצאה' : l.edit ? 'יש לעדכן רשומה קיימת' : 'חסרה'}</Status></div>
      <dl className="facts"><dt>שם</dt><dd><bdi dir="ltr">{shortName(l.name, domain)}</bdi></dd><dt>ערך</dt><dd><bdi dir="ltr">{l.value}</bdi><IconButton icon="copy" label="העתקת הערך" onClick={() => void copyString(l.value)} /></dd>{l.priority != null && <><dt>עדיפות</dt><dd>{l.priority}</dd></>}</dl></div>
  ))}</div>
}
