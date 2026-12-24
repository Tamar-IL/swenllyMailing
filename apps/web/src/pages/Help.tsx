/** apps/web/src/pages/Help.tsx — short answers for each screen, found by topic or by a word. */
import type { HelpTopic } from '../i18n/heHelp.ts';
import { useState } from 'react';
import { Link } from 'react-router-dom';
import { Button, TextField } from '../components/primitives.tsx';
import { ScreenHeader } from '../components/status.tsx';
import { help as hh } from '../i18n/index.ts';
import { useAccess } from '../lib/access.ts';

/** Every word typed must appear in the question, the answer or the topic. */
export const findHelp = (topics: HelpTopic[], typed: string): HelpTopic[] => {
  const words = typed.trim().toLowerCase().split(/\s+/).filter(Boolean);
  if (words.length === 0) return topics;
  return topics.map((t) => ({ ...t, items: t.items.filter((i) => words.every((w) => `${t.title} ${i.q} ${i.a}`.toLowerCase().includes(w))) })).filter((t) => t.items.length > 0);
};

export function HelpScreen() {
  const may = useAccess();
  const [typed, setTyped] = useState('');
  const searching = typed.trim() !== '';
  const topics = findHelp(hh.topics.filter((t) => t.needs === undefined || may[t.needs]), typed);
  const count = topics.reduce((n, t) => n + t.items.length, 0);
  return (
    <div className="help">
      <ScreenHeader title={hh.page.title} />
      <p className="section__description">{hh.page.intro}</p>
      <TextField label={hh.page.search} help={hh.page.searchHelp} type="search" value={typed} onChange={(e) => setTyped(e.currentTarget.value)} />
      <p className={searching && count > 0 ? 'footnote' : 'visually-hidden'} role="status">{searching ? (count > 0 ? hh.page.found(count) : hh.page.none) : ''}</p>
      {searching && count === 0 ? <><p>{hh.page.none}</p><div><Button variant="secondary" onClick={() => setTyped('')}>{hh.page.clear}</Button></div></> : null}
      {searching ? null : (
        <nav aria-label={hh.page.topics}><ul className="help__topics">{topics.map((t) => <li key={t.id}><a href={`#help-${t.id}`}>{t.title}</a></li>)}</ul></nav>
      )}
      {topics.map((t) => (
        <section key={t.id} id={`help-${t.id}`} className="section help__topic" aria-labelledby={`help-${t.id}-h`}>
          <div className="section__head"><h2 id={`help-${t.id}-h`} className="section__title">{t.title}</h2>
            {t.id === 'account' ? null : <Link to={t.to}>{hh.page.open(t.title)}</Link>}</div>
          {t.items.map((i) => <details key={i.q} className="help__item" open={searching || undefined}><summary>{i.q}</summary><p>{i.a}</p></details>)}
        </section>
      ))}
    </div>
  );
}
