/**
 * apps/web/src/components/people/BulkDialog.tsx — one action on many people: choose (a group), see the server's own count,
 * confirm. The count is bound to what was shown: if the list moves in between, the server refuses and the new numbers are
 * shown instead. A long removal goes in steps on the server; if it stops half way, the dialog says how many left and how
 * many did not, and offers the rest. There is no action here that subscribes, confirms or brings anyone back.
 */
import type { BulkAction, BulkEffect } from '../../i18n/hePeople.ts';
import { useEffect, useRef, useState } from 'react';
import { Button, Loading, Modal, TextField } from '../primitives.tsx';
import { InfoStrip } from '../status.tsx';
import { groupNameMessage } from '../groups.tsx';
import { SelectField, usableGroups, useStable } from '../automation.tsx';
import { api, type GroupView } from '../../lib/api.ts';
import { codeOf } from '../../lib/ft2.ts';
import { peopleError } from '../../lib/people.ts';
import { people as t } from '../../i18n/index.ts';

const NEW = 'new';
/** The server removes this many at a time; above it the wait is long enough to mention. */
const STEP = 1000;
type Review = { group: { id: string; name: string } | null; effect: BulkEffect; reviewDigest: string; changed: boolean };

export function BulkDialog({ action, selection, groups, onClose, onDone }: {
  action: BulkAction | null; selection: unknown; groups: readonly GroupView[]; onClose: () => void; onDone: (message: string) => void;
}) {
  const [groupId, setGroupId] = useState('');
  const [newName, setNewName] = useState('');
  const [review, setReview] = useState<Review | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const inFlight = useRef(false);
  /** A group made on the way to the review is reused when the owner goes back and forth. */
  const made = useRef<{ id: string; name: string } | null>(null);
  /** What a removal that stopped half way did so far. */
  const [partial, setPartial] = useState<{ gone: number; left: number } | null>(null);
  const close = useStable(() => { if (partial) onDone(t.bulk.partial(partial.gone, partial.left)); else onClose(); });
  const plain = usableGroups(groups).filter((g) => !g.rule);

  const guarded = async (fn: () => Promise<void>) => {
    if (inFlight.current) return;
    inFlight.current = true; setBusy(true); setError(null);
    try { await fn(); } catch (err) { setError(peopleError(err)); } finally { inFlight.current = false; setBusy(false); }
  };
  const preview = async (group: Review['group'], changed = false) => {
    const out = await api<{ effect: BulkEffect; reviewDigest: string }>('/api/subscribers/bulk/preview', { method: 'POST', body: { action, selection, ...(group ? { groupId: group.id } : {}) } });
    setReview({ group, ...out, changed });
  };
  const next = () => guarded(async () => {
    if (groupId === NEW) {
      const name = newName.trim();
      if (made.current?.name !== name) {
        try { made.current = { id: (await api<{ group: { id: string } }>('/api/groups', { method: 'POST', body: { name } })).group.id, name }; }
        catch (err) { setError(groupNameMessage(err)); return; }
      }
      await preview(made.current);
    } else {
      const g = plain.find((x) => x.id === groupId)!;
      await preview({ id: g.id, name: g.name });
    }
  });
  const commit = () => guarded(async () => {
    if (!review || !action) return;
    try {
      const out = await api<{ effect: BulkEffect; remaining: number }>('/api/subscribers/bulk', { method: 'POST', body: { action, selection, reviewDigest: review.reviewDigest, ...(review.group ? { groupId: review.group.id } : {}) } });
      const gone = (partial?.gone ?? 0) + out.effect.changed;
      if (out.remaining === 0) { onDone(t.bulk.done(action, gone, review.group?.name ?? '')); return; }
      setPartial({ gone, left: out.remaining });
      await preview(review.group);
    } catch (err) {
      if (codeOf(err) !== 'review_changed') throw err;
      await preview(review.group, true);
    }
  });

  useEffect(() => {
    setGroupId(''); setNewName(''); setReview(null); setError(null); setPartial(null); made.current = null;
    if (action === 'unsubscribe') void guarded(() => preview(null));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [action]);

  if (action === null) return null;
  const n = review?.effect.changed ?? 0;
  const ready = groupId === NEW ? newName.trim() !== '' : groupId !== '';
  return (
    <Modal
      open title={t.bulk.title[action]} onClose={close}
      footer={review === null ? (
        <>
          <Button variant="secondary" onClick={close}>{t.bulk.cancel}</Button>
          {action === 'unsubscribe' ? null : ready
            ? <Button variant="primary" loading={busy} onClick={() => void next()}>{t.bulk.next}</Button>
            : <Button variant="primary" disabled disabledReason={t.errors['group_required']!}>{t.bulk.next}</Button>}
        </>
      ) : n === 0 ? <Button variant="secondary" onClick={close}>{t.bulk.close}</Button> : (
        <>
          <Button variant="secondary" onClick={close}>{partial ? t.bulk.close : t.bulk.cancel}</Button>
          {review.group ? <Button variant="quiet" onClick={() => { setReview(null); setError(null); }}>{t.bulk.back}</Button> : null}
          <Button variant={action === 'unsubscribe' ? 'destructive' : 'primary'} loading={busy} onClick={() => void commit()}>{t.bulk.confirm(action, n)}</Button>
        </>
      )}
    >
      {review === null && action !== 'unsubscribe' ? (
        <form className="mini-form" onSubmit={(e) => { e.preventDefault(); if (ready) void next(); }}>
          <SelectField label={action === 'add_to_group' ? t.bulk.whichGroup : t.bulk.fromWhichGroup} value={groupId} onChange={(v) => { setGroupId(v); setError(null); }}
            options={[...plain.map((g) => ({ value: g.id, label: g.name })), ...(action === 'add_to_group' ? [{ value: NEW, label: t.bulk.newGroup }] : [])]} />
          {groupId === NEW ? <TextField label={t.bulk.newGroupName} value={newName} maxLength={40} onChange={(e) => setNewName(e.currentTarget.value)} /> : null}
          {plain.length === 0 && action === 'remove_from_group' ? <p className="footnote">{t.bulk.noGroups}</p> : <p className="footnote">{t.bulk.smartNote}</p>}
        </form>
      ) : null}
      {review === null && action === 'unsubscribe' && !error ? <Loading label={t.bulk.counting} /> : null}
      {review ? (
        <div className="bulk-review">
          {partial ? <InfoStrip tone="warn"><p role="alert">{t.bulk.partial(partial.gone, partial.left)}</p>{n > 0 ? <p>{t.bulk.partialNext}</p> : null}</InfoStrip> : null}
          {review.changed ? <InfoStrip tone="warn"><p role="alert">{t.bulk.changed}</p></InfoStrip> : null}
          {n === 0 ? <p>{t.bulk.nothing[action]}</p> : (
            <>
              <p className="bulk-review__lead" role="status">{t.bulk.summary(action, review.effect, review.group?.name ?? '')}</p>
              <p className="footnote">{action === 'unsubscribe' ? t.bulk.unsubscribeNote : action === 'remove_from_group' ? t.bulk.stay : review.effect.active < n ? t.bulk.joinNote : t.bulk.stay}</p>
              {action === 'unsubscribe' && n > STEP ? <p className="footnote">{t.bulk.takesTime}</p> : null}
              {action === 'add_to_group' ? <p className="footnote">{t.bulk.automationNote}</p> : null}
            </>
          )}
        </div>
      ) : null}
      {error ? <InfoStrip tone="warn"><p role="alert">{error}</p></InfoStrip> : null}
    </Modal>
  );
}
