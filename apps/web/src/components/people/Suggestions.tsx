/** apps/web/src/components/people/Suggestions.tsx — ready-made smart groups with live counts, one click each. */
import { useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import { Button, ErrorState, Loading } from '../primitives.tsx';
import { InfoStrip } from '../status.tsx';
import { groupNameMessage } from '../groups.tsx';
import { api, type GroupRule } from '../../lib/api.ts';
import { codeOf } from '../../lib/ft2.ts';
import type { Suggestion } from '../../lib/people.ts';
import { useMe, useQuery, useToast } from '../../lib/hooks.tsx';
import { main as he } from '../../i18n/index.ts';
import { people as t } from '../../i18n/index.ts';

export const suggestionText = (s: Suggestion): { name: string; why: string } | null =>
  (s.field ? t.smart.dayWeek(s.field.name, s.field.birthday) : t.smart.items[s.key] ?? null);

export function Suggestions({ onCreated, onAdapt }: { onCreated: () => void; onAdapt?: (start: { name: string; rule: GroupRule }) => void }) {
  const owner = useMe().user.role === 'owner';
  const toast = useToast();
  const list = useQuery<{ suggestions: Suggestion[] }>('/api/group-suggestions');
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const inFlight = useRef(false);
  const create = async (s: Suggestion, name: string) => {
    if (inFlight.current) return;
    inFlight.current = true; setBusy(s.key); setError(null);
    try { await api('/api/group-suggestions', { method: 'POST', body: { key: s.key, name } }); toast(t.smart.created(name)); list.refetch(); onCreated(); }
    catch (err) { setError(t.errors[codeOf(err) ?? ''] ?? groupNameMessage(err)); }
    finally { inFlight.current = false; setBusy(null); }
  };
  if (list.error) return <ErrorState title={t.loadFailed} onRetry={list.refetch} retryLabel={t.retry} />;
  if (!list.data) return <Loading label={he.shell.loading} />;
  return (
    <section aria-labelledby="ready-groups">
      <h2 id="ready-groups" className="page-sub">{t.smart.suggestionsTitle}</h2>
      <p className="footnote">{t.smart.suggestionsHelp}</p>
      {error ? <InfoStrip tone="warn"><p role="alert">{error}</p></InfoStrip> : null}
      <ul className="ready-list">
        {list.data.suggestions.map((s) => {
          const x = suggestionText(s);
          return x === null ? null : (
            <li key={s.key} className="ready">
              <div className="ready__main"><h3 className="ready__name" dir="auto">{x.name}</h3><p className="ready__why">{x.why}</p></div>
              <span className="ready__count num">{t.smart.matching(s.matching)}</span>
              {s.group ? <Link className="btn btn--quiet btn--sm" to={`/subscribers/groups/${s.group.id}`} aria-label={t.smart.existsOf(s.group.name)}>{t.smart.exists}</Link>
                : owner ? (
                  <span className="ready__do">
                    {onAdapt && s.rule ? <Button variant="quiet" size="sm" aria-label={t.smart.adaptOf(x.name)} onClick={() => onAdapt({ name: x.name, rule: s.rule! })}>{t.smart.adapt}</Button> : null}
                    <Button variant="secondary" size="sm" loading={busy === s.key} aria-label={t.smart.createOf(x.name)} onClick={() => void create(s, x.name)}>{t.smart.create}</Button>
                  </span>
                ) : <span />}
            </li>
          );
        })}
      </ul>
    </section>
  );
}
