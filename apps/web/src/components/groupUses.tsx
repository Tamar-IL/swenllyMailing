/**
 * apps/web/src/components/groupUses.tsx — archiving or deleting a group: what uses it is shown first, by name, with what
 * will happen to each. The list that was shown goes back with the action (`usesDigest`); if something began to use the
 * group in the meantime the server answers with the new list, and the owner looks again.
 */
import { useEffect, useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import { growth as hg, main as he } from '../i18n/index.ts';
import { api, ApiError, type GroupUse, type GroupUses } from '../lib/api.ts';
import { codeOf, fallbackMessage } from '../lib/ft2.ts';
import { formatDate, formatDateTime } from '../lib/format.ts';
import { Button, ErrorState, Loading, Modal } from './primitives.tsx';
import { InfoStrip } from './status.tsx';
import { ScreenLink } from './refused.tsx';

export type GroupEnd = 'archive' | 'delete';
const t = hg.uses;

const pathOf = (u: GroupUse): string => {
  if (u.how === 'mailing' || u.how === 'draft' || u.how === 'part') return u.status === 'draft' ? `/broadcasts/new?draft=${u.id}` : `/broadcasts/${u.id}`;
  if (u.how === 'form') return `/subscribers/forms/${u.id}`;
  if (u.how === 'rule') return `/subscribers/groups/${u.id}`;
  if (u.how === 'topic') return '/settings/preferences';
  if (u.how === 'import') return `/subscribers/import/${u.id}`;
  return u.how === 'api' ? '/integrations' : `/automations/${u.id}`;
};
const whenOf = (u: GroupUse): string | null => {
  if (u.at === null) return null;
  if (u.how === 'api') return t.lastUsed(formatDate(u.at));
  return u.how === 'mailing' || u.how === 'part' ? (u.status === 'scheduled' ? t.due(formatDateTime(u.at)) : null) : null;
};
const nameOf = (u: GroupUse): string => u.name ?? (u.at ? t.importOf(formatDate(u.at)) : t.noName);
const effectOf = (u: GroupUse, end: GroupEnd): string => {
  if (end === 'delete') return u.blocksDelete ? t.blocks : t.deleted[u.how] ?? t.blocks;
  // A mailing already waiting for the owner does not stop again.
  return u.how === 'mailing' && u.status === 'paused' ? t.pausedMailing : t.archived[u.how] ?? '';
};

/** One line for each thing: an automation that uses the group in three places is one automation, and its line names the three. */
export function thingsOf(uses: readonly GroupUse[]): GroupUse[][] {
  const things = new Map<string, GroupUse[]>();
  for (const u of uses) {
    // Two topics may stand on one group, and both carry its id.
    const key = u.how === 'topic' ? `topic:${u.name}` : `${pathOf(u)}`;
    things.set(key, [...(things.get(key) ?? []), u]);
  }
  return [...things.values()];
}

export function GroupUsesList({ uses, end }: { uses: readonly GroupUse[]; end: GroupEnd }) {
  return (
    <ul className="group-uses">
      {thingsOf(uses).map((places) => {
        const u = places[0]!, when = whenOf(u);
        const effects = [...new Set(places.map((p) => effectOf(p, end)))];
        return (
          <li key={`${u.how}:${u.id}:${u.name}`}>
            <p><span className="muted">{t.kind[u.how]}</span> <ScreenLink to={pathOf(u)} instead={<bdi>{nameOf(u)}</bdi>}><bdi>{nameOf(u)}</bdi></ScreenLink>{when ? <span className="muted"> · {when}</span> : null}</p>
            {end === 'delete' && t.place[u.how] ? <p className="field__help">{places.map((p) => t.place[p.how]).join(' ')}</p> : null}
            <p className="field__help">{effects.join(' ')}</p>
          </li>
        );
      })}
    </ul>
  );
}

export function GroupEndDialog({ end: asked, group, onClose, onDone }: {
  end: GroupEnd | null; group: { id: string; name: string; archivedAt: string | null }; onClose: () => void;
  onDone: (end: GroupEnd, draftsCleared: number) => void;
}) {
  const [end, setEnd] = useState<GroupEnd>('archive');
  const [data, setData] = useState<GroupUses | null>(null);
  const [failed, setFailed] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const inFlight = useRef(false);

  const load = async (): Promise<void> => {
    setFailed(false); setData(null);
    try { setData(await api<GroupUses>(`/api/groups/${group.id}/uses`)); } catch { setFailed(true); }
  };
  useEffect(() => { if (asked) { setEnd(asked); setNotice(null); void load(); } /* eslint-disable-next-line react-hooks/exhaustive-deps */ }, [asked, group.id]);

  const go = async (): Promise<void> => {
    if (inFlight.current || !data) return;
    inFlight.current = true; setBusy(true); setNotice(null);
    try {
      const body = { usesDigest: data.digest };
      const out = end === 'archive' ? await api<{ draftsCleared?: number }>(`/api/groups/${group.id}/archive`, { method: 'POST', body })
        : await api<{ draftsCleared?: number }>(`/api/groups/${group.id}`, { method: 'DELETE', body });
      onDone(end, out?.draftsCleared ?? 0);
    } catch (err) {
      const code = codeOf(err);
      if ((code === 'group_uses_changed' || code === 'group_in_use') && err instanceof ApiError) {
        const d = err.detail as Partial<GroupUses>;
        setData({ uses: d.uses ?? [], sentTo: d.sentTo ?? 0, canDelete: d.canDelete ?? code !== 'group_in_use', digest: d.digest ?? '' });
        if (code === 'group_uses_changed') setNotice(t.changed);
      } else setNotice(fallbackMessage(err, he.errors.saveFailed));
    } finally { inFlight.current = false; setBusy(false); }
  };

  const stuck = end === 'delete' && data !== null && !data.canDelete;
  const title = end === 'archive' ? he.groups.archive : stuck ? he.groups.inUseTitle : he.groups.deleteTitle;
  return (
    <Modal
      open={asked !== null} title={title} onClose={onClose}
      footer={(
        <>
          <Button variant="secondary" onClick={onClose}>{he.groups.cancel}</Button>
          {data === null ? null : stuck
            ? (group.archivedAt ? null : <Button variant="primary" onClick={() => { setEnd('archive'); setNotice(null); }}>{t.archiveInstead}</Button>)
            : end === 'archive'
              ? <Button variant="primary" loading={busy} onClick={() => void go()}>{he.groups.archive}</Button>
              : <Button variant="destructive" loading={busy} onClick={() => void go()}>{he.groups.deleteAction}</Button>}
        </>
      )}
    >
      {failed ? <ErrorState title={he.errors.loadFailed} onRetry={() => void load()} retryLabel={he.errors.retry} /> : null}
      {!failed && data === null ? <Loading label={he.shell.loading} /> : null}
      {notice ? <InfoStrip tone="warn"><p role="alert">{notice}</p></InfoStrip> : null}
      {data === null ? null : (
        <>
          {stuck ? <p role="alert">{data.sentTo > 0 && !data.uses.some((u) => u.blocksDelete) ? he.interpolate(he.groups.inUseBody, { name: group.name }).join('') : t.stuck}</p>
            : <p>{he.interpolate(end === 'archive' ? he.groups.archiveConfirm : he.groups.deleteConfirm, { name: group.name }).join('')}</p>}
          {data.uses.length > 0 ? (
            <>
              <p className="field__label">{t.intro(thingsOf(data.uses).length)}</p>
              <GroupUsesList uses={data.uses} end={end} />
            </>
          ) : stuck ? null : <p className="muted">{t.none}</p>}
        </>
      )}
    </Modal>
  );
}
