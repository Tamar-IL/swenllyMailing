/**
 * apps/web/src/pages/AutomationDetail.tsx — `/automations/:id`: where it starts, what stops it, the path
 * itself with its numbers, a trial run, and on / off. Everything is edited while it is OFF (the server enforces it).
 */
import { useEffect, useRef, useState } from 'react';
import { Link, useNavigate, useParams } from 'react-router-dom';
import { Button, EmptyState, ErrorState, Loading, Modal, TextField } from '../components/primitives.tsx';
import { InfoStrip, ScreenHeader } from '../components/status.tsx';
import {
  TriggerPicker, autoMessage, repeats, triggerBody, triggerDraft, triggerProblem, triggerSentence, triggerWho, useStable, type TriggerDraft,
} from '../components/automation.tsx';
import { EditDialog, saveAutomation, type FlowDialogProps } from '../components/editDialog.tsx';
import { ExitsDialog, RepeatDialog, StepDialog, type Place } from '../components/flowEdit.tsx';
import { TrialDialog } from '../components/flowTrial.tsx';
import { ExitList, FlowView, pathWord, stepTitle } from '../components/flowView.tsx';
import { ActivateDialog, composerLink } from '../components/automationActivate.tsx';
import { statusClass } from './Automations.tsx';
import { account } from '../i18n/index.ts';
const ownerOnly = account.ownerOnly;
import { main as he } from '../i18n/index.ts';
import { flows as hf } from '../i18n/index.ts';
import { growth as hg } from '../i18n/index.ts';
import { api, type AutomationStep, type AutomationView, type DateFieldOption } from '../lib/api.ts';
import { formatDateTime } from '../lib/format.ts';
import { useIsOwner, useQuery, useToast } from '../lib/hooks.tsx';

type Dialog =
  | { kind: 'activate' } | { kind: 'rename' } | { kind: 'delete' } | { kind: 'trigger' } | { kind: 'exits' } | { kind: 'repeat' } | { kind: 'trial' }
  | { kind: 'step'; step: AutomationStep | null; place: Place } | { kind: 'remove'; step: AutomationStep } | null;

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
  const steps = a.steps;
  const ran = a.activatedAt !== null;
  const show = (d: Dialog) => { setError(null); setDialog(d); };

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
    const out = await api<{ automation: AutomationView }>(`/api/automations/${a.id}/steps/${step.id}`, { method: 'DELETE' });
    apply(out.automation); close(); toast(hf.step.removed);
  });

  return (
    <>
      <p><Link to="/automations" className="btn btn--text btn--sm">{hg.auto.back}</Link></p>
      <ScreenHeader
        title={a.name}
        chip={<span className={statusClass(a.status)}>{hg.auto.status[a.status]}</span>}
        actions={(
          <>
            {steps.length > 0 ? <Button variant="secondary" onClick={() => show({ kind: 'trial' })}>{hf.trial.open}</Button> : null}
            {!owner ? (active ? null : <Button variant="primary" disabled disabledReason={ownerOnly.turnOn}>{hg.auto.turnOn}</Button>) : active
              ? <Button variant="secondary" loading={busy} onClick={() => void pause()}>{hg.auto.pause}</Button>
              : !steps.some((s) => s.kind !== 'check')
                ? <Button variant="primary" disabled disabledReason={hf.activate.noSteps}>{hg.auto.turnOn}</Button>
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
          <p className="footnote">{triggerWho(a)}</p>
          {a.trigger.kind === 'yearly_date' ? <p className="footnote">{hf.trigger.yearlyWho}</p> : null}
          {a.trigger.kind === 'file_requested' || a.trigger.kind === 'any_file_requested' ? <p className="footnote">{hg.auto.fileOnlySubscribers}</p> : null}
          {a.activatedAt !== null ? <p className="footnote">{hg.auto.triggerFixed}</p> : null}
        </div>
        {!active && a.activatedAt === null
          ? <Button variant="quiet" onClick={() => setDialog({ kind: 'trigger' })}>{hg.auto.changeTrigger}</Button>
          : null}
      </section>

      <div className="trigger-row">
        <section className="card trigger-card" aria-labelledby="exits-h">
          <div>
            <h2 id="exits-h" className="trigger-card__title">{hf.exits.title}</h2>
            <ExitList automation={a} />
          </div>
          {active ? null : <Button variant="quiet" aria-label={`${hf.exits.change}: ${hf.exits.title}`} onClick={() => show({ kind: 'exits' })}>{hf.exits.change}</Button>}
        </section>
        {repeats(a) ? (
          <section className="card trigger-card" aria-labelledby="repeat-h">
            <div>
              <h2 id="repeat-h" className="trigger-card__title">{hf.repeat.title}</h2>
              <p>{hf.repeat.is(a.repeatMonths, a.trigger.kind)}</p>
              {a.trigger.byDate && a.repeatMonths === null ? <InfoStrip tone="warn"><p>{hf.repeat.dateOnce}</p></InfoStrip> : null}
            </div>
            {active ? null : <Button variant="quiet" aria-label={`${hf.exits.change}: ${hf.repeat.title}`} onClick={() => show({ kind: 'repeat' })}>{hf.exits.change}</Button>}
          </section>
        ) : null}
      </div>

      <section className="section" aria-labelledby="steps-h">
        <h2 id="steps-h" className="section__title">{hf.flow.title}</h2>
        <p className="section__description">{active ? hf.flow.locked : hf.flow.help}</p>
        {a.planLimitedAt ? <InfoStrip tone="warn"><p>{hf.flow.planLimited}</p></InfoStrip> : null}
        {ran ? (
          <ul className="flow-people">
            <li>{hf.flow.now(a.people.active)}</li><li>{hf.flow.finished(a.people.finished)}</li><li>{hf.flow.leftAll(a.people.left)}</li>
          </ul>
        ) : null}
        <FlowView
          automation={a} numbers={ran} start={triggerSentence(a.trigger)}
          details={(s) => (s.kind !== 'message' ? null : (
            <>
              {s.designed || s.lintStatus === 'warn' ? (
                <p className="timeline__meta">
                  {s.designed ? <span className="chip-neutral">{hg.auto.designed}</span> : null}
                  {s.lintStatus === 'warn' ? <span className="chip-neutral chip-neutral--warn">{hg.auto.hasWarnings}</span> : null}
                </p>
              ) : null}
              {s.heldUntil ? <p className="timeline__held">{he.interpolate(hg.auto.held, { when: formatDateTime(s.heldUntil) }).join('')}</p> : null}
            </>
          ))}
          actions={(s) => {
            if (active && s.kind !== 'message') return null;
            const title = stepTitle(s);
            const isMessage = s.kind === 'message';
            const removable = !(isMessage && s.sent > 0) && !steps.some((x) => x.parentId === s.id);
            return (
              <div className="timeline__actions">
                {isMessage && !active ? <Link className="btn btn--secondary btn--sm" to={composerLink(s.id, a.id)} aria-label={`${hg.auto.edit}: ${title}`}>{hg.auto.edit}</Link> : null}
                {isMessage && (s.sent > 0 || active) ? <Link className="btn btn--quiet btn--sm" to={`/broadcasts/${s.id}`} aria-label={`${hg.auto.report}: ${title}`}>{hg.auto.report}</Link> : null}
                {active ? null : (
                  <>
                    <Button variant={isMessage ? 'quiet' : 'secondary'} size="sm" aria-label={`${isMessage ? hg.auto.changeDelay : hf.step.edit}: ${title}`}
                      onClick={() => show({ kind: 'step', step: s, place: null })}>{isMessage ? hg.auto.changeDelay : hf.step.edit}</Button>
                    {removable ? <Button variant="quiet" size="sm" aria-label={`${hf.step.remove}: ${title}`} onClick={() => show({ kind: 'remove', step: s })}>{hf.step.remove}</Button> : null}
                  </>
                )}
              </div>
            );
          }}
          {...(active ? {} : {
            adder: (at: { parent: AutomationStep; path: 'yes' | 'no' } | null) => (at === null
              ? <Button variant="secondary" onClick={() => show({ kind: 'step', step: null, place: null })}>{hf.step.add}</Button>
              : <Button variant="quiet" size="sm" aria-label={hf.step.addInPath(pathWord(at.path), stepTitle(at.parent))} onClick={() => show({ kind: 'step', step: null, place: { parentId: at.parent.id, path: at.path } })}>{hf.step.add}</Button>),
          })}
        />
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
      <StepDialog a={a} open={dialog?.kind === 'step'} step={dialog?.kind === 'step' ? dialog.step : null} place={dialog?.kind === 'step' ? dialog.place : null} onClose={close}
        onSaved={(n) => { if (n.steps.length > steps.length) toast(hf.step.added); apply(n); setDialog(null); }} />
      <ExitsDialog a={a} open={dialog?.kind === 'exits'} onClose={close} onSaved={(n) => { apply(n); setDialog(null); }} />
      <RepeatDialog a={a} open={dialog?.kind === 'repeat'} onClose={close} onSaved={(n) => { apply(n); setDialog(null); }} />
      <TrialDialog a={a} open={dialog?.kind === 'trial'} onClose={close} />

      <Modal
        open={dialog?.kind === 'remove'} title={hf.step.removeTitle} onClose={close}
        footer={(
          <>
            <Button variant="secondary" onClick={close}>{hg.auto.cancel}</Button>
            <Button variant="destructive" loading={busy} onClick={() => { if (dialog?.kind === 'remove') void removeStep(dialog.step); }}>{hf.step.remove}</Button>
          </>
        )}
      >
        {dialog?.kind === 'remove' ? <p>{hf.step.removeConfirm(stepTitle(dialog.step))}</p> : null}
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

function RenameDialog({ a, open, onClose, onSaved }: FlowDialogProps & { open: boolean }) {
  const [name, setName] = useState(a.name);
  useEffect(() => { if (open) setName(a.name); }, [open, a.name]);
  return (
    <EditDialog open={open} title={hg.auto.renameTitle} submitLabel={hg.auto.save} onClose={onClose}
      onSubmit={async () => { onSaved(await saveAutomation(`/api/automations/${a.id}`, { name })); }}>
      <TextField label={hg.auto.nameLabel} help={hg.auto.nameHelp} value={name} data-autofocus onChange={(e) => setName(e.currentTarget.value)} />
    </EditDialog>
  );
}

function TriggerDialog({ a, open, onClose, onSaved }: FlowDialogProps & { open: boolean }) {
  const [t, setT] = useState<TriggerDraft>(() => triggerDraft(a.trigger));
  const list = useQuery<{ dateFields?: DateFieldOption[] }>(open ? '/api/automations' : null);
  useEffect(() => { if (open) setT(triggerDraft(a.trigger)); /* eslint-disable-next-line react-hooks/exhaustive-deps */ }, [open]);
  return (
    <EditDialog open={open} title={hg.auto.triggerTitle} submitLabel={hg.auto.save} onClose={onClose}
      onSubmit={async () => {
        const missing = triggerProblem(t);
        if (missing !== null) return missing;
        onSaved(await saveAutomation(`/api/automations/${a.id}`, { trigger: triggerBody(t) }));
      }}>
      <TriggerPicker value={t} onChange={setT} dateFields={list.data?.dateFields ?? []} />
    </EditDialog>
  );
}
