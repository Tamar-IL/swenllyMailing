/**
 * apps/web/src/pages/AutomationDetail.tsx — `/automations/:id`: where it starts, the messages on a timeline
 * counted from that start, and on / off. Everything is edited while it is OFF (the server enforces it).
 */
import { useEffect, useRef, useState } from 'react';
import { Link, useNavigate, useParams } from 'react-router-dom';
import { UserText } from '../lib/bidi.tsx';
import { Button, EmptyState, ErrorState, Loading, Modal, TextArea, TextField } from '../components/primitives.tsx';
import { InfoStrip, ScreenHeader } from '../components/status.tsx';
import {
  DelayInput, TriggerPicker, autoMessage, delayLabel, orderedSteps, triggerBody, triggerComplete, triggerSentence,
  useDelayInput, useStable, type TriggerDraft,
} from '../components/automation.tsx';
import { ActivateDialog, composerLink } from '../components/automationActivate.tsx';
import { statusClass } from './Automations.tsx';
import { ownerOnly } from '../i18n/heAccount.ts';
import * as he from '../i18n/he.ts';
import * as hg from '../i18n/heGrowth.ts';
import { api, type AutomationStep, type AutomationView } from '../lib/api.ts';
import { formatDateTime, formatNumber } from '../lib/format.ts';
import { useIsOwner, useQuery, useToast } from '../lib/hooks.tsx';

type Dialog =
  | { kind: 'activate' } | { kind: 'rename' } | { kind: 'delete' } | { kind: 'trigger' } | { kind: 'add' }
  | { kind: 'delay'; step: AutomationStep } | { kind: 'remove'; step: AutomationStep } | null;

export function AutomationDetailScreen() {
  const { id = '' } = useParams();
  const navigate = useNavigate();
  const owner = useIsOwner();
  const toast = useToast();
  const q = useQuery<{ automation: AutomationView }>(`/api/automations/${id}`);
  const [local, setLocal] = useState<AutomationView | null>(null);
  const [dialog, setDialog] = useState<Dialog>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const inFlight = useRef(false);
  // The newest answer wins: a write returns the whole automation, a refetch replaces it.
  useEffect(() => { if (q.data) setLocal(q.data.automation); }, [q.data]);
  const a = local;
  const close = useStable(() => { setDialog(null); setError(null); });

  if (q.loading && !a) return <Loading label={he.shell.loading} />;
  if (q.error?.isNotFound) {
    return <EmptyState title={hg.auto.notFound} action={<Link to="/automations" className="btn btn--secondary btn--sm">{hg.auto.back}</Link>} />;
  }
  if (!a) return <ErrorState title={he.errors.loadFailed} onRetry={q.refetch} retryLabel={he.errors.retry} />;

  const active = a.status === 'active';
  const steps = orderedSteps(a.steps);

  /** One write at a time; a refusal stays in the open dialog, in words. */
  const run = async (fn: () => Promise<void>) => {
    if (inFlight.current) return;
    inFlight.current = true; setBusy(true); setError(null);
    try { await fn(); }
    catch (err) { setError(autoMessage(err)); }
    finally { inFlight.current = false; setBusy(false); }
  };
  const apply = (next: AutomationView) => { q.supersede(); setLocal(next); };

  const pause = () => run(async () => {
    const out = await api<{ automation: AutomationView }>(`/api/automations/${a.id}/pause`, { method: 'POST' });
    apply(out.automation); toast(hg.auto.paused);
  });
  const remove = () => run(async () => {
    await api(`/api/automations/${a.id}`, { method: 'DELETE' });
    toast(hg.auto.deleted); navigate('/automations');
  });
  const removeStep = (step: AutomationStep) => run(async () => {
    const out = await api<{ automation: AutomationView }>(`/api/automations/${a.id}/steps/${step.broadcastId}`, { method: 'DELETE' });
    apply(out.automation); close(); toast(hg.auto.removed);
  });

  return (
    <>
      <p><Link to="/automations" className="btn btn--text btn--sm">{hg.auto.back}</Link></p>
      <ScreenHeader
        title={a.name}
        chip={<span className={statusClass(a.status)}>{hg.auto.status[a.status]}</span>}
        actions={!owner ? (active ? undefined : <Button variant="primary" disabled disabledReason={ownerOnly.turnOn}>{hg.auto.turnOn}</Button>) : (
          <>
            {active
              ? <Button variant="secondary" loading={busy} onClick={() => void pause()}>{hg.auto.pause}</Button>
              : steps.length === 0
                ? <Button variant="primary" disabled disabledReason={hg.auto.noStepsReason}>{hg.auto.turnOn}</Button>
                : <Button variant="primary" onClick={() => { setError(null); setDialog({ kind: 'activate' }); q.refetch(); }}>
                    {a.status === 'paused' ? hg.auto.turnOnAgain : hg.auto.turnOn}
                  </Button>}
          </>
        )}
      />
      {active ? <p className="footnote">{hg.auto.pauseNote}</p> : null}
      {error && dialog === null ? <InfoStrip tone="warn"><p role="alert">{error}</p></InfoStrip> : null}

      <section className="card trigger-card" aria-labelledby="trigger-h">
        <div>
          <h2 id="trigger-h" className="trigger-card__title">{hg.auto.triggerTitle}</h2>
          <p className="trigger-card__sentence">{triggerSentence(a.trigger)}</p>
          <p className="footnote">{a.activatedAt === null ? hg.auto.onlyNew : hg.auto.onlyRecent}</p>
          {a.trigger.kind === 'file_requested' ? <p className="footnote">{hg.auto.fileOnlySubscribers}</p> : null}
          {a.activatedAt !== null ? <p className="footnote">{hg.auto.triggerFixed}</p> : null}
        </div>
        {!active && a.activatedAt === null
          ? <Button variant="quiet" onClick={() => setDialog({ kind: 'trigger' })}>{hg.auto.changeTrigger}</Button>
          : null}
      </section>

      <section className="section" aria-labelledby="steps-h">
        <h2 id="steps-h" className="section__title">{hg.auto.stepsTitle}</h2>
        <p className="section__description">{active ? hg.auto.lockedActive : hg.auto.stepsHelp}</p>

        {steps.length === 0 ? <p>{hg.auto.noSteps}</p> : (
          <ol className="timeline">
            {steps.map((s, i) => (
              <li key={s.broadcastId} className="timeline__item">
                <p className="timeline__when">{delayLabel(s.delayMinutes)}</p>
                <div className="timeline__card">
                  <p className="timeline__number">{he.interpolate(hg.auto.stepNumber, { n: i + 1 }).join('')}</p>
                  <h3 className="timeline__subject"><UserText value={s.subject} /></h3>
                  <p className="timeline__meta">
                    {s.designed ? <span className="chip-neutral">{hg.auto.designed}</span> : null}
                    {s.lintStatus === 'warn' ? <span className="chip-neutral chip-neutral--warn">{hg.auto.hasWarnings}</span> : null}
                    {s.sent > 0 || s.waiting > 0 || a.activatedAt !== null ? (
                      <>
                        <span>{he.interpolate(hg.auto.sentCount, { n: formatNumber(s.sent) }).join('')}</span>
                        <span>{he.interpolate(hg.auto.waitingCount, { n: formatNumber(s.waiting) }).join('')}</span>
                      </>
                    ) : null}
                  </p>
                  {s.heldUntil ? <p className="timeline__held">{he.interpolate(hg.auto.held, { when: formatDateTime(s.heldUntil) }).join('')}</p> : null}
                  <div className="timeline__actions">
                    {active ? null : <Link className="btn btn--secondary btn--sm" to={composerLink(s.broadcastId, a.id)}
                      aria-label={`${hg.auto.edit}: ${s.subject}`}>{hg.auto.edit}</Link>}
                    {s.sent > 0 || active ? <Link className="btn btn--quiet btn--sm" to={`/broadcasts/${s.broadcastId}`}>{hg.auto.report}</Link> : null}
                    {active ? null : (
                      <>
                        <Button variant="quiet" size="sm" aria-label={`${hg.auto.changeDelay}: ${s.subject}`} onClick={() => { setError(null); setDialog({ kind: 'delay', step: s }); }}>{hg.auto.changeDelay}</Button>
                        {s.sent === 0 ? <Button variant="quiet" size="sm" aria-label={`${hg.auto.remove}: ${s.subject}`} onClick={() => { setError(null); setDialog({ kind: 'remove', step: s }); }}>{hg.auto.remove}</Button> : null}
                      </>
                    )}
                  </div>
                </div>
              </li>
            ))}
          </ol>
        )}
        {active ? null : <div><Button variant="secondary" onClick={() => { setError(null); setDialog({ kind: 'add' }); }}>{hg.auto.addStep}</Button></div>}
      </section>

      <div className="head-actions">
        <Button variant="quiet" onClick={() => { setError(null); setDialog({ kind: 'rename' }); }}>{hg.auto.rename}</Button>
        {active || !owner ? null : <Button variant="destructive" onClick={() => { setError(null); setDialog({ kind: 'delete' }); }}>{hg.auto.delete}</Button>}
      </div>

      <ActivateDialog
        automation={a} open={dialog?.kind === 'activate'} onClose={close}
        onDone={(next) => { apply(next); setDialog(null); toast(hg.auto.activated); }}
        onStale={q.refetch}
      />
      <RenameDialog a={a} open={dialog?.kind === 'rename'} onClose={close} onSaved={(n) => { apply(n); setDialog(null); }} />
      <TriggerDialog a={a} open={dialog?.kind === 'trigger'} onClose={close} onSaved={(n) => { apply(n); setDialog(null); }} />
      <AddStepDialog a={a} open={dialog?.kind === 'add'} onClose={close} onSaved={(n) => { apply(n); setDialog(null); toast(hg.auto.stepAdded); }} />
      <DelayDialog a={a} step={dialog?.kind === 'delay' ? dialog.step : null} onClose={close} onSaved={(n) => { apply(n); setDialog(null); }} />

      <Modal
        open={dialog?.kind === 'remove'} title={hg.auto.removeTitle} onClose={close}
        footer={(
          <>
            <Button variant="secondary" onClick={close}>{hg.auto.cancel}</Button>
            <Button variant="destructive" loading={busy} onClick={() => { if (dialog?.kind === 'remove') void removeStep(dialog.step); }}>{hg.auto.remove}</Button>
          </>
        )}
      >
        {dialog?.kind === 'remove' ? <p>{he.interpolate(hg.auto.removeConfirm, { subject: dialog.step.subject }).join('')}</p> : null}
        {error ? <InfoStrip tone="warn"><p role="alert">{error}</p></InfoStrip> : null}
      </Modal>

      <Modal
        open={dialog?.kind === 'delete'} title={hg.auto.delete} onClose={close}
        footer={(
          <>
            <Button variant="secondary" onClick={close}>{hg.auto.cancel}</Button>
            <Button variant="destructive" loading={busy} onClick={() => void remove()}>{hg.auto.deleteAction}</Button>
          </>
        )}
      >
        <p>{he.interpolate(hg.auto.deleteConfirm, { name: a.name }).join('')}</p>
        {error ? <InfoStrip tone="warn"><p role="alert">{error}</p></InfoStrip> : null}
      </Modal>
    </>
  );
}

/** The frame the four editing dialogs share: one request per click, the refusal inside the dialog. */
function EditDialog({
  open, title, submitLabel, onClose, onSubmit, children,
}: {
  open: boolean; title: string; submitLabel: string; onClose: () => void;
  /** Returns a sentence when the input is not ready; otherwise does the write. */
  onSubmit: () => Promise<string | void>;
  children: React.ReactNode;
}) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const inFlight = useRef(false);
  useEffect(() => { if (open) setError(null); }, [open]);
  const submit = async () => {
    if (inFlight.current) return;
    inFlight.current = true; setBusy(true); setError(null);
    try { const refusal = await onSubmit(); if (refusal) setError(refusal); }
    catch (err) { setError(autoMessage(err)); }
    finally { inFlight.current = false; setBusy(false); }
  };
  return (
    <Modal
      open={open} title={title} onClose={onClose}
      footer={(
        <>
          <Button variant="secondary" onClick={onClose}>{hg.auto.cancel}</Button>
          <Button variant="primary" loading={busy} onClick={() => void submit()}>{submitLabel}</Button>
        </>
      )}
    >
      <form className="mini-form" onSubmit={(e) => { e.preventDefault(); void submit(); }}>{children}</form>
      {error ? <InfoStrip tone="warn"><p role="alert">{error}</p></InfoStrip> : null}
    </Modal>
  );
}

type DialogProps = { a: AutomationView; onClose: () => void; onSaved: (next: AutomationView) => void };
const patch = async (path: string, body: unknown, method: 'PATCH' | 'POST' = 'PATCH'): Promise<AutomationView> =>
  (await api<{ automation: AutomationView }>(path, { method, body })).automation;

function RenameDialog({ a, open, onClose, onSaved }: DialogProps & { open: boolean }) {
  const [name, setName] = useState(a.name);
  useEffect(() => { if (open) setName(a.name); }, [open, a.name]);
  return (
    <EditDialog open={open} title={hg.auto.renameTitle} submitLabel={hg.auto.save} onClose={onClose}
      onSubmit={async () => { onSaved(await patch(`/api/automations/${a.id}`, { name })); }}>
      <TextField label={hg.auto.nameLabel} help={hg.auto.nameHelp} value={name} data-autofocus onChange={(e) => setName(e.currentTarget.value)} />
    </EditDialog>
  );
}

function TriggerDialog({ a, open, onClose, onSaved }: DialogProps & { open: boolean }) {
  const from = (): TriggerDraft => ({ kind: a.trigger.kind, groupId: a.trigger.groupId ?? '', fileId: a.trigger.fileId ?? '' });
  const [t, setT] = useState<TriggerDraft>(from);
  useEffect(() => { if (open) setT(from()); /* eslint-disable-next-line react-hooks/exhaustive-deps */ }, [open]);
  return (
    <EditDialog open={open} title={hg.auto.triggerTitle} submitLabel={hg.auto.save} onClose={onClose}
      onSubmit={async () => {
        if (!triggerComplete(t)) return hg.auto.errors['automation_trigger_invalid'];
        onSaved(await patch(`/api/automations/${a.id}`, { trigger: triggerBody(t) }));
      }}>
      <TriggerPicker value={t} onChange={setT} />
    </EditDialog>
  );
}

function AddStepDialog({ a, open, onClose, onSaved }: DialogProps & { open: boolean }) {
  const [subject, setSubject] = useState('');
  const [body, setBody] = useState('');
  const delay = useDelayInput(0);
  const last = a.steps.reduce((n, s) => Math.max(n, s.delayMinutes), 0);
  useEffect(() => {
    if (open) { setSubject(''); setBody(''); delay.reset(a.steps.length === 0 ? 0 : last + 3 * 1440); }
    /* eslint-disable-next-line react-hooks/exhaustive-deps */
  }, [open]);
  return (
    <EditDialog open={open} title={hg.auto.addStepTitle} submitLabel={hg.auto.add} onClose={onClose}
      onSubmit={async () => {
        if (subject.trim() === '') return hg.auto.needSubject;
        if (body.trim() === '') return hg.auto.needBody;
        if (delay.minutes === null) return hg.auto.delayBad;
        onSaved(await patch(`/api/automations/${a.id}/steps`, { delayMinutes: delay.minutes, subject, bodyText: body }, 'POST'));
      }}>
      <TextField label={hg.auto.stepSubject} value={subject} data-autofocus onChange={(e) => setSubject(e.currentTarget.value)} />
      <TextArea label={hg.auto.stepBody} help={hg.auto.stepBodyHelp} rows={6} value={body} onChange={(e) => setBody(e.currentTarget.value)} />
      <DelayInput state={delay} />
    </EditDialog>
  );
}

function DelayDialog({ a, step, onClose, onSaved }: DialogProps & { step: AutomationStep | null }) {
  const delay = useDelayInput(0);
  useEffect(() => { if (step) delay.reset(step.delayMinutes); /* eslint-disable-next-line react-hooks/exhaustive-deps */ }, [step?.broadcastId]);
  return (
    <EditDialog open={step !== null} title={hg.auto.delayTitle} submitLabel={hg.auto.save} onClose={onClose}
      onSubmit={async () => {
        if (delay.minutes === null) return hg.auto.delayBad;
        onSaved(await patch(`/api/automations/${a.id}/steps/${step!.broadcastId}`, { delayMinutes: delay.minutes }));
      }}>
      <DelayInput state={delay} />
    </EditDialog>
  );
}
