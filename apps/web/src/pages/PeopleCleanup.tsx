/**
 * apps/web/src/pages/PeopleCleanup.tsx — `/subscribers/cleanup`: who never confirmed, who cannot be reached, who has been
 * quiet. The page counts and explains; it never removes. "Quiet" is said to be what it is: no file request and no mail to
 * our addresses, because opens are not measured and replies go to the owner's own mailbox.
 */
import { useRef, useState } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import { Button, ErrorState, Loading } from '../components/primitives.tsx';
import { InfoStrip, ScreenHeader } from '../components/status.tsx';
import { SelectField } from '../components/automation.tsx';
import { SubscribersSubnav } from '../components/subnav.tsx';
import { groupNameMessage } from '../components/groups.tsx';
import { ruleMessage } from '../components/ruleBuilder.tsx';
import { api } from '../lib/api.ts';
import { codeOf } from '../lib/ft2.ts';
import type { Cleanup } from '../lib/people.ts';
import { formatDate } from '../lib/format.ts';
import { useMe, useQuery, useToast } from '../lib/hooks.tsx';
import { main as he } from '../i18n/index.ts';
import { people as t } from '../i18n/index.ts';
import { ScreenLink } from '../components/refused.tsx';

const RANGES = [90, 180, 365, 730];

export function PeopleCleanupScreen() {
  const owner = useMe().user.role === 'owner';
  const toast = useToast();
  const [params, setParams] = useSearchParams();
  const days = RANGES.includes(Number(params.get('days'))) ? Number(params.get('days')) : 180;
  const page = useQuery<Cleanup>(`/api/subscribers/cleanup?days=${days}`);
  const [made, setMade] = useState<{ id: string; name: string; days: number } | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const inFlight = useRef(false);
  const range = t.cleanup.silentRanges[days]!;

  const makeGroup = async () => {
    if (inFlight.current) return;
    inFlight.current = true; setBusy(true); setError(null);
    const name = t.cleanup.groupName(range);
    try {
      let id: string;
      try { id = (await api<{ group: { id: string } }>('/api/groups', { method: 'POST', body: { name } })).group.id; }
      catch (err) { setError(groupNameMessage(err)); return; }
      try { await api(`/api/groups/${id}/rule`, { method: 'POST', body: { rule: { match: 'all', conditions: [{ kind: 'activity', op: 'silent', days }] } } }); }
      catch (err) {
        await api(`/api/groups/${id}`, { method: 'DELETE' }).catch(() => {});
        setError(ruleMessage(err)); return;
      }
      setMade({ id, name, days }); toast(t.smart.created(name));
    } catch (err) { setError(codeOf(err) ? t.saveFailed : he.errors.offline); } finally { inFlight.current = false; setBusy(false); }
  };

  const c = page.data;
  const group = made?.days === days ? made : null;
  return (
    <>
      <ScreenHeader title={he.subscribers.title} />
      <SubscribersSubnav />
      <div className="people-intro">
        <h2 className="page-sub">{t.cleanup.title}</h2>
        <p className="lead">{t.cleanup.lead}{c ? ` ${t.cleanup.active(c.active)}` : ''}</p>
      </div>
      {page.loading && !c ? <Loading label={he.shell.loading} /> : null}
      {page.error ? <ErrorState title={t.loadFailed} onRetry={page.refetch} retryLabel={t.retry} /> : null}
      {c && !page.error ? (
        <div className="cleanup">
          <section className="cleanup__part" aria-labelledby="cl-silent">
            <h3 id="cl-silent">{t.cleanup.silentTitle}</h3>
            <div className="cleanup__range">
              <SelectField label={t.cleanup.silentLabel} placeholder={null} value={String(days)} options={RANGES.map((d) => ({ value: String(d), label: t.cleanup.silentRanges[d]! }))}
                onChange={(v) => setParams(v === '180' ? {} : { days: v }, { replace: true })} />
            </div>
            <p role="status" className="cleanup__number">{page.loading ? t.list.updating : c.silent === 0 ? t.cleanup.silentNone : t.cleanup.silent(c.silent, range)}</p>
            <p>{t.cleanup.silentHonest}</p>
            {c.silent > 0 ? (
              <>
                <p>{t.cleanup.silentAdvice}</p>
                <div className="cleanup__actions">
                  {owner ? (group
                    ? <Link className="btn btn--secondary btn--md" to={`/subscribers/groups/${group.id}`}>{t.cleanup.openGroup}</Link>
                    : <Button variant="secondary" loading={busy} onClick={() => void makeGroup()}>{t.cleanup.makeGroup}</Button>) : null}
                  {group ? <ScreenLink className="btn btn--primary btn--md" to="/broadcasts/new">{t.cleanup.write}</ScreenLink> : null}
                  <Link className="btn btn--text btn--md" to={`/subscribers?status=ACTIVE&silent=${days}`}>{t.cleanup.show}</Link>
                </div>
                {group ? <p className="footnote" role="status">{t.cleanup.groupMade(group.name)}</p> : null}
                {error ? <InfoStrip tone="warn"><p role="alert">{error}</p></InfoStrip> : null}
              </>
            ) : null}
          </section>
          <section className="cleanup__part" aria-labelledby="cl-bounced">
            <h3 id="cl-bounced">{t.cleanup.bouncedTitle}</h3>
            <p className="cleanup__number">{c.bounced === 0 ? t.cleanup.bouncedNone : t.cleanup.bounced(c.bounced)}</p>
            {c.bounced > 0 ? <><p>{t.cleanup.bouncedTip}</p><Link className="btn btn--text btn--md" to="/subscribers?status=BOUNCED">{t.cleanup.show}</Link></> : null}
          </section>
          <section className="cleanup__part" aria-labelledby="cl-pending">
            <h3 id="cl-pending">{t.cleanup.pendingTitle}</h3>
            <p className="cleanup__number">{c.pending === 0 ? t.cleanup.pendingNone : t.cleanup.pending(c.pending)}</p>
            {c.pending > 0 ? (
              <>
                {c.nextExpiry ? <p>{t.cleanup.pendingExpiry(formatDate(c.nextExpiry))}</p> : null}
                <Link className="btn btn--text btn--md" to="/subscribers?status=PENDING">{t.cleanup.show}</Link>
              </>
            ) : null}
          </section>
        </div>
      ) : null}
    </>
  );
}
