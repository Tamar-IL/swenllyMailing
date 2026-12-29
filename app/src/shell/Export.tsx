/** All the data of the business in one file, for whoever manages it. */
import { useState } from 'react'
import { api, connected } from '../data/api'
import { Button, closeDialog, openDialog, toast } from '../ui'

export const openExport = () => openDialog({ title: 'ייצוא כל הנתונים', body: <Export /> })
function Export() {
  const [busy, setBusy] = useState(false), [error, setError] = useState<string>()
  const go = async () => { setBusy(true); setError(undefined); try { await api.export(); closeDialog(); toast('ההורדה התחילה') } catch (e) { setError((e as Error).message); setBusy(false) } }
  return (
    <div className="support">
      <p>קובץ ZIP אחד, עם טבלאות שנפתחות ב־Excel: מנויים, רישום ההסכמה, קבוצות, דיוורים ומסירות, מיילים שהתקבלו, יומן הפעילות והצוות. מצורפים גם הדיוורים עצמם, הקבצים והתמונות.</p>
      <p className="quiet">{connected ? 'הטיוטות נשמרות בדפדפן, ולכן אינן בקובץ. הקובץ מכיל פרטים של אנשים, וכדאי לשמור אותו במקום מוגן. שאר מי שבניהול מלא יקבלו על כך הודעה.' : 'זו הדגמה, ולכן אין מה להוריד. במערכת המחוברת הקובץ יורד למחשב.'}</p>
      {error && <p className="error" role="alert">{error}</p>}
      <div className="row"><Button cls="dark" icon="import" data-autofocus="" disabled={busy || !connected} onClick={() => void go()}>{busy ? 'מכינים את הקובץ' : 'הורדה'}</Button><Button onClick={closeDialog}>ביטול</Button></div>
    </div>
  )
}
