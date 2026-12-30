/** The accessibility statement and the privacy policy. Open to everyone, with or without an account. */
import { useEffect } from 'react'
import { ready, STATEMENTS, UPDATED } from '../data/legal'
import { fullDate, hebrewDate } from '../data/calendar'
import { isOut } from '../data/db'
import { Button, Logo } from '../ui'
import { navigate } from '../shell/router'

export function Legal({ page }: { page: keyof typeof STATEMENTS }) {
  const s = STATEMENTS[page], other = page === 'privacy' ? 'accessibility' : 'privacy', at = new Date(UPDATED + 'T12:00:00')
  useEffect(() => { document.querySelector('.legal')?.scrollTo(0, 0) }, [page])
  return (
    <main className="legal" data-scroll="">
      <article>
        <header><Logo /><Button icon="back" cls="line" onClick={() => navigate(isOut() ? '' : 'home')}>חזרה ל־Laiby</Button></header>
        <h1>{s.title}</h1><p className="lead">{s.lead}</p>
        {!ready() && <p className="draftNote" role="note">טיוטה. חסרים פרטי העסק, והנוסח ממתין לבדיקה של עורך דין.</p>}
        {s.parts.map((p) => <section key={p.title}><h2>{p.title}</h2>{p.text?.map((t) => <p key={t}>{t}</p>)}{p.list && <ul>{p.list.map((t) => <li key={t}>{t}</li>)}</ul>}</section>)}
        <footer><span>עדכון אחרון: {fullDate(at)}, {hebrewDate(at)}</span><LegalLinks only={other} /></footer>
      </article>
    </main>
  )
}
export const LegalLinks = ({ only }: { only?: keyof typeof STATEMENTS }) => <span className="legalLinks">{(['privacy', 'accessibility'] as const).filter((p) => !only || p === only).map((p) => <Button key={p} cls="link" onClick={() => navigate(p)}>{STATEMENTS[p].title}</Button>)}</span>
