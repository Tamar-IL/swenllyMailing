/** A person's page: what they chose by mail, newest first, in their own words. Nothing to show and the feature unused: nothing. */
import { Section } from '../status.tsx';
import { UserText } from '../../lib/bidi.tsx';
import { preferences as hp } from '../../i18n/index.ts';
import { formatDateTime } from '../../lib/format.ts';
import { useQuery } from '../../lib/hooks.tsx';

type History = { changes: { at: string; words: string; general: boolean; pausedUntil: string | null; picked: string[] }[] };

export function PreferenceHistory({ subscriberId }: { subscriberId: string }) {
  const history = useQuery<History>(`/api/subscribers/${subscriberId}/preferences`);
  const rows = history.data?.changes ?? [];
  if (rows.length === 0) return null;
  return (
    <Section title={hp.person.title}>
      <ul className="plain-list">
        {rows.map((c) => (
          <li key={c.at}>
            <span className="num muted">{formatDateTime(c.at)}</span>{' '}
            {c.picked.length > 0 ? hp.person.picked(c.picked.join(', ')) : hp.person.nothing} · {hp.person.general(c.general)}
            {c.pausedUntil ? ` · ${hp.person.paused(formatDateTime(c.pausedUntil))}` : ''}
            {c.words ? <div className="footnote"><UserText value={hp.person.wrote(c.words)} /></div> : null}
          </li>
        ))}
      </ul>
    </Section>
  );
}
