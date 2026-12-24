/**
 * apps/web/src/components/sendModal.tsx — the send confirmation (doc 21 §8.5, decision B4).
 *
 * THE MODAL RENDERS FROM THE SERVER, NOT FROM THE EDITOR. On open it reads
 * `GET /api/broadcasts/:id/review` (content, audience, who really receives, and the
 * `contentDigest`), then takes the draft lock with that digest (`POST /send-lock`). The digest
 * rides on `acknowledge-warnings` and `schedule`: the owner commits exactly what the modal showed.
 *
 * A 409 `content_changed` from ANY of those calls (the draft was edited elsewhere, an assistant
 * wrote to it before the lock, the audience group's membership moved, the group was deleted)
 * means the same thing: nothing was sent, and what is on screen is stale. The modal says so,
 * re-reads the review, takes the lock again for the new digest, and shows the fresh state. The
 * owner may then send what they now see; it is never sent on the old digest.
 *
 * Closing the modal (or leaving the screen) releases the lock (`DELETE /send-lock`, idempotent).
 */
import { SendingPace } from './SendingPace.tsx';
import { useEffect, useRef, useState } from 'react';
import { Button, Modal, Loading } from './primitives.tsx';
import { Pair, PairGrid } from './data.tsx';
import { InfoStrip } from './status.tsx';
import { AudiencePicker, RecipientsFact, choosableGroups, whoGets } from './audience.tsx';
import { DesignFrame, estimateHeight } from './designer/DesignFrame.tsx';
import { defaultSchedule, resolveSchedule, SchedulePicker } from './designer/SchedulePicker.tsx';
import { campaigns as hc, designer as heD } from '../i18n/index.ts';
import { Machine, UserText } from '../lib/bidi.tsx';
import { main as he } from '../i18n/index.ts';
import { preferences as hp } from '../i18n/index.ts';
import {
  api, ApiError, type AudienceChoice, type BroadcastReview, type GroupView, type ScheduleOutcome,
} from '../lib/api.ts';
import { audienceComplete, codeOf, fallbackMessage } from '../lib/ft2.ts';
import { formatNumber } from '../lib/format.ts';
import { unseenWords } from '../lib/design.ts';

/** More than this many consecutive digest mismatches is not a race: stop and say so. */
const MAX_RELOADS = 3;

type View =
  | { kind: 'loading' }
  | { kind: 'ready'; review: BroadcastReview }
  | { kind: 'error'; text: string };

export type SendModalProps = {
  open: boolean;
  broadcastId: string;
  groups: GroupView[];
  /** Active subscribers on the whole list: the count beside "all" in the picker. */
  activeTotal: number;
  ownerEmail: string;
  displayName: string;
  /** The assistant is switched on for this account (`assistantEnabled(me)`); the lock line exists only then. */
  assistantOn?: boolean;
  /** A pause continuing its own list: the audience is the people who are left, so it cannot be changed here. */
  audienceFixed?: boolean;
  /** The lint rail's state, only to word the lint row and to know whether warnings need acknowledging. */
  lintWarned: boolean;
  /** The owner ticked the warnings acknowledgement: send it (digest-bound) before scheduling. */
  acknowledgeWarnings: boolean;
  /** Persist a changed audience on the draft (PATCH + lint). The modal then re-reads the review. */
  onAudienceChange: (next: AudienceChoice) => Promise<void>;
  onClose: () => void;
  onScheduled: (outcome: Extract<ScheduleOutcome, { ok: true }>) => void;
  /** A refusal that belongs to the composer's own rail (lint, labelling, billing). */
  onRefused: (outcome: Extract<ScheduleOutcome, { ok: false }>) => void;
};

function Unseen({ review }: { review: BroadcastReview }) {
  const { preheader, replies, fallbacks } = unseenWords(review);
  if (preheader === '' && replies.length === 0 && fallbacks.length === 0) return null;
  return (
    <div className="review-unseen">
      <p className="review-preview__title">{heD.schedule.unseenTitle}</p>
      {preheader === '' ? null : <p>{heD.schedule.unseenPreheader}: <UserText value={preheader} /></p>}
      {replies.map((r) => <p key={r.id}>{heD.schedule.unseenReply} <UserText value={r.label} />: <UserText value={r.subject} /></p>)}
      {fallbacks.map((f) => <p key={f}>{heD.schedule.unseenFallback}: <UserText value={f} /></p>)}
    </div>
  );
}

export function SendModal(p: SendModalProps) {
  const [view, setView] = useState<View>({ kind: 'loading' });
  const [changed, setChanged] = useState(false);
  const [refusal, setRefusal] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [local, setLocal] = useState<AudienceChoice>({ kind: null, groupId: null });
  const [schedule, setSchedule] = useState(() => defaultSchedule());
  const inFlight = useRef(false);
  const locked = useRef(false);
  const generation = useRef(0);

  const unlock = () => {
    if (!locked.current) return;
    locked.current = false;
    void api(`/api/broadcasts/${p.broadcastId}/send-lock`, { method: 'DELETE' }).catch(() => { /* idempotent; the lock expires with the next edit */ });
  };

  /** Read the review and lock the version it describes. Repeats while the digest keeps moving. */
  const load = async (wasChanged: boolean) => {
    const mine = ++generation.current;
    setView({ kind: 'loading' }); setRefusal(null);
    if (wasChanged) setChanged(true);
    try {
      for (let attempt = 0; attempt < MAX_RELOADS; attempt += 1) {
        const review = await api<BroadcastReview>(`/api/broadcasts/${p.broadcastId}/review`);
        if (mine !== generation.current) return;
        if (review.status !== 'draft' && review.status !== 'paused') { setView({ kind: 'error', text: he.sendModal.notDraft }); return; }
        try {
          await api(`/api/broadcasts/${p.broadcastId}/send-lock`, { method: 'POST', body: { contentDigest: review.contentDigest } });
        } catch (err) {
          if (codeOf(err) === 'content_changed') { setChanged(true); continue; }
          throw err;
        }
        if (mine !== generation.current) { void api(`/api/broadcasts/${p.broadcastId}/send-lock`, { method: 'DELETE' }).catch(() => undefined); return; }
        locked.current = true;
        setLocal({ kind: review.audience.kind, groupId: review.audience.groupId });
        setView({ kind: 'ready', review });
        return;
      }
      setView({ kind: 'error', text: he.sendModal.lockFailed });
    } catch (err) {
      if (mine !== generation.current) return;
      const text = codeOf(err) === 'broadcast_conflict' ? he.sendModal.notDraft
        : codeOf(err) === 'owner_only' ? he.sendModal.ownerOnly
        : err instanceof ApiError && err.isOffline ? he.errors.offline
          : he.sendModal.loadFailed;
      setView({ kind: 'error', text });
    }
  };

  useEffect(() => {
    if (!p.open) return undefined;
    setChanged(false);
    setSchedule(defaultSchedule());
    void load(false);
    return () => { generation.current += 1; unlock(); };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [p.open, p.broadcastId]);

  const review = view.kind === 'ready' ? view.review : null;
  const choosable = choosableGroups(p.groups);
  const showPicker = !p.audienceFixed && (choosable.length > 0 || (review?.audience.choiceRequired ?? false));
  const complete = audienceComplete(local);
  const zero = review !== null && review.audience.kind === 'group' && review.audience.sendable === 0;
  const problem = review?.audience.groupArchived ? 'unusable' as const : null;

  const send = async () => {
    if (inFlight.current || !review) return;
    const { at, problem: when } = resolveSchedule(schedule);
    if (when !== null) { setRefusal(when); return; }
    inFlight.current = true; setBusy(true); setRefusal(null);
    try {
      if (p.acknowledgeWarnings) {
        await api(`/api/broadcasts/${p.broadcastId}/acknowledge-warnings`, { method: 'POST', body: { contentDigest: review.contentDigest } });
      }
      const outcome = await api<ScheduleOutcome>(`/api/broadcasts/${p.broadcastId}/schedule`, {
        method: 'POST', body: { contentDigest: review.contentDigest, ...(at === null ? {} : { at }) },
      });
      if (outcome.ok) { locked.current = false; p.onScheduled(outcome); return; }
      if (outcome.reason === 'content_changed') { inFlight.current = false; setBusy(false); await load(true); return; }
      if (outcome.reason === 'audience_unchosen' || outcome.reason === 'audience_group_unusable' || outcome.reason === 'audience_empty') {
        setRefusal(he.audience.refusal[outcome.reason]!);
        await refresh();
        return;
      }
      // Lint, labelling or billing: the composer's rail owns those. The lock is released on close.
      p.onRefused(outcome);
    } catch (err) {
      if (codeOf(err) === 'content_changed') { inFlight.current = false; setBusy(false); await load(true); return; }
      if (err instanceof ApiError && err.code === 'bad_request' && err.message.startsWith('at ')) { setRefusal(heD.schedule.past); return; }
      setRefusal(codeOf(err) === 'broadcast_conflict' ? he.sendModal.notDraft : codeOf(err) === 'owner_only' ? he.sendModal.ownerOnly : fallbackMessage(err, he.composer.scheduleFailed));
    } finally { inFlight.current = false; setBusy(false); }
  };

  /** Re-read after a refusal that did not change the digest: the lock stays, the numbers update. */
  const refresh = async () => {
    try {
      const fresh = await api<BroadcastReview>(`/api/broadcasts/${p.broadcastId}/review`);
      setLocal({ kind: fresh.audience.kind, groupId: fresh.audience.groupId });
      setView({ kind: 'ready', review: fresh });
    } catch { /* the refusal sentence is already on screen */ }
  };

  const changeAudience = async (next: AudienceChoice) => {
    setLocal(next);
    if (!audienceComplete(next)) return;
    setBusy(true);
    try {
      await p.onAudienceChange(next);
      setBusy(false);
      await load(false);
    } catch (err) { setRefusal(codeOf(err) === 'owner_only' ? he.sendModal.ownerOnly : he.audience.saveFailed); setBusy(false); }
  };

  const close = () => { generation.current += 1; unlock(); p.onClose(); };

  const sendDisabledReason = review === null ? he.sendModal.loading
    : showPicker && !complete ? he.sendModal.chooseFirst
      : zero ? he.audience.zeroActive
        : resolveSchedule(schedule).problem;
  const sendLabel = schedule.later ? heD.schedule.confirm : he.composer.send;

  const subjectTitle = review?.subject ?? '';
  return (
    <Modal
      open={p.open} width={640} onClose={close}
      title={he.interpolate(he.composer.confirmTitle, { subject: subjectTitle }).join('')}
      footer={(
        <>
          <Button variant="secondary" onClick={close}>{he.composer.cancel}</Button>
          {sendDisabledReason !== null
            ? <Button variant="primary" disabled disabledReason={sendDisabledReason}>{sendLabel}</Button>
            : <Button variant="primary" loading={busy} data-autofocus onClick={() => void send()}>{sendLabel}</Button>}
        </>
      )}
    >
      {view.kind === 'loading' ? <Loading label={he.sendModal.loading} /> : null}
      {view.kind === 'error' ? <InfoStrip tone="warn"><p role="alert">{view.text}</p></InfoStrip> : null}

      {changed && review ? (
        <InfoStrip tone="warn">
          <p role="alert">{he.sendModal.changed}</p>
          <p>{he.sendModal.changedRefreshed}</p>
          <div className="strip-actions"><Button variant="secondary" onClick={close}>{he.sendModal.backToDraft}</Button></div>
        </InfoStrip>
      ) : null}
      {changed && view.kind === 'error' ? (
        <div className="strip-actions"><Button variant="secondary" onClick={close}>{he.sendModal.backToDraft}</Button></div>
      ) : null}

      {review ? (
        <>
          {showPicker ? (
            <AudiencePicker
              groups={p.groups} value={local} onChange={(n) => void changeAudience(n)} disabled={busy}
              activeTotal={p.activeTotal}
              groupProblem={problem}
            />
          ) : null}
          <PairGrid>
            <Pair label={he.composer.confirmFields.recipients}>
              <RecipientsFact kind={whoGets(review.audience)} groupName={review.audience.groupName} sendable={review.audience.sendable} />
              <div className="footnote">
                {review.audience.kind === 'group'
                  ? he.interpolate(he.sendModal.excludedGroup, { k: formatNumber(review.audience.excluded.pending) }).join('')
                  : he.interpolate(he.composer.recipientsExcluded, { n: formatNumber(review.audience.excluded.pending) }).join('')}
              </div>
              {review.audience.excluded.suppressed > 0 ? <div className="footnote">{hc.review.blocked(review.audience.excluded.suppressed)}</div> : null}
              {review.audience.excluded.notChosen ? <div className="footnote">{hp.held.choice(review.audience.excluded.notChosen)}</div> : null}
              {review.audience.excluded.paused ? <div className="footnote">{hp.held.pause(review.audience.excluded.paused)}</div> : null}
            </Pair>
            <Pair label={he.sendModal.subject}><UserText value={review.subject} /></Pair>
            {review.subjectB ? <Pair label={heD.schedule.subjectSecond}><UserText value={review.subjectB} /></Pair> : null}
            <Pair label={he.composer.confirmFields.sentAs}><UserText value={p.displayName} /></Pair>
            <Pair label={he.composer.confirmFields.repliesTo}><Machine value={p.ownerEmail} /></Pair>
            <Pair label={he.composer.confirmFields.removal}>{he.composer.confirmRemoval}</Pair>
            <Pair label={he.composer.confirmFields.lint}>{p.lintWarned ? he.composer.confirmLintWarned : he.composer.confirmLintPassed}</Pair>
          </PairGrid>
          <SendingPace pace={review.pace} />
          <Unseen review={review} />
          {review.design ? (
            <div className="review-preview">
              <p className="review-preview__title">{heD.schedule.previewTitle}</p>
              <DesignFrame
                src={`/api/broadcasts/${p.broadcastId}/preview?d=${encodeURIComponent(review.contentDigest)}`}
                width={600} height={estimateHeight(review.design, 600)} title={heD.preview.frame}
              />
            </div>
          ) : <pre className="paste-block paste-block--compact review-body" dir="rtl" lang="he" aria-label={he.sendModal.body}>{review.bodyText}</pre>}
          <SchedulePicker value={schedule} onChange={(v) => { setSchedule(v); setRefusal(null); }} restUntil={review.restUntil ?? null} />
          {refusal ? <InfoStrip tone="warn"><p role="alert">{refusal}</p></InfoStrip> : null}
          {/* Critic m-3: the line promises the assistant is held off, so it exists only when there is one. */}
          {p.assistantOn ? <p className="lock-line">{he.sendModal.lockLine}</p> : null}
        </>
      ) : null}
    </Modal>
  );
}
