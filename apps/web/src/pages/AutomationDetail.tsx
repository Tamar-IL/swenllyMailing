/**
 * apps/web/src/pages/AutomationDetail.tsx — `/automations/:id`: where it starts, what stops it, the path
 * itself with its numbers, a trial run, and on / off. Everything is edited while it is OFF (the server enforces it).
 */
import { useEffect, useRef, useState } from 'react';
import { Link, useNavigate, useParams } from 'react-router-dom';
import { Button, EmptyState, ErrorState, Loading, Modal, TextField } from '../components/primitives.tsx';
import { InfoStrip, ScreenHeader } from '../components/status.tsx';
import {
  TriggerPicker, autoMessage, delayLabel, repeats, triggerBody, triggerDraft, triggerProblem, triggerNotes, triggerSentence, triggerWho, useStable, lasting, type TriggerDraft,
} from '../components/automation.tsx';
import { EditDialog, saveAutomation, type FlowDialogProps } from '../components/editDialog.tsx';
import { ExitsDialog, RepeatDialog, StepDialog, WaitDialog, type Place } from '../components/flowEdit.tsx';
import { TrialDialog } from '../components/flowTrial.tsx';
import { ExitList, FlowView, StepNumbers, bareName, pathWord, stepTitle } from '../components/flowView.tsx';
import { FlowMap, MapNode } from '../components/flowMap.tsx';
import { ActivateDialog, StepContent, StoppedNote, composerLink } from '../components/automationActivate.tsx';
import { droppedSentences } from '../components/automationCopies.tsx';
import { statusClass } from './Automations.tsx';
import { account } from '../i18n/index.ts';
const ownerOnly = account.ownerOnly;
import { main as he } from '../i18n/index.ts';
import { flows as hf } from '../i18n/index.ts';
import { growth as hg } from '../i18n/index.ts';
import { api, type AutomationStep, type AutomationBeside, type AutomationView, type CopyOutcome, type DateFieldOption, type SendingStop } from '../lib/api.ts';
import { insideOf, moveBody, placeBody, type MoveBody, type Slot } from '../lib/flow.ts';
import { formatDateTime } from '../lib/format.ts';
import { useIsOwner, useQuery, useToast } from '../lib/hooks.tsx';

type Dropped = Pick<CopyOutcome, 'droppedFiles' | 'droppedConditions'>;
type Dialog =
  | { kind: 'activate' } | { kind: 'rename' } | { kind: 'delete' } | { kind: 'trigger' } | { kind: 'exits' } | { kind: 'repeat' } | { kind: 'trial' }
  | { kind: 'step'; step: AutomationStep | null; place: Place; slot?: Slot; side?: boolean } | { kind: 'wait'; step: AutomationStep }
  | { kind: 'read'; step: AutomationStep } | { kind: 'remove'; step: AutomationStep } | null;

/** The map or the list: the same flow, so the choice is only about looking. A phone starts with the list; what was chosen last is kept. */
const VIEW_KEY = 'swenlly.flow.view';
function firstView(): 'map' | 'list' {
  try {
    const kept = window.localStorage.getItem(VIEW_KEY);
    if (kept === 'map' || kept === 'list') return kept;
  } catch { /* storage may be blocked */ }
  return typeof window.matchMedia === 'function' && window.matchMedia('(min-width:761px)').matches ? 'map' : 'list';
}

export function AutomationDetailScreen() {
  const { id = '' } = useParams();
  const navigate = useNavigate();
  const owner = useIsOwner();
  const toast = useToast();
  const q = useQuery<Partial<AutomationBeside> & { automation: AutomationView; sendingStopped?: SendingStop | null }>(`/api/automations/${id}`);
  const [local, setLocal] = useState<AutomationView | null>(null);
  const [dialog, setDialog] = useState<Dialog>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const inFlight = useRef(false);
  const [view, setView] = useState(firstView);
  const [moving, setMoving] = useState<string | null>(null);
  const [undo, setUndo] = useState<{ stepId: string; body: MoveBody; said: string } | null>(null);
  /** The card the keyboard was on, for after a move: the map is drawn again and the button it stood on is gone. */
  const land = useRef<string | null>(null);
  useEffect(() => {
    if (land.current === null) return;
    document.querySelector<HTMLElement>(`[data-step="${land.current}"] .map-card__open`)?.focus();
    land.current = null;
  });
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
  /** The allowance can run out between two looks at it, and then only the last sweep knows. */
  const stopped: SendingStop | null = q.data?.sendingStopped ?? (a.planLimitedAt ? 'quota' : null);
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
  const apply = (next: AutomationView) => { q.supersede(); setLocal(next); setUndo(null); };
  const look = (v: 'map' | 'list') => { setView(v); setMoving(null); try { window.localStorage.setItem(VIEW_KEY, v); } catch { /* not kept, still shown */ } };

  const pause = () => run(async () => {
    const out = await api<{ automation: AutomationView }>(`/api/automations/${a.id}/pause`, { method: 'POST' });
    apply(out.automation); toast(hg.auto.paused);
  });
  const remove = () => run(async () => {
    await api(`/api/automations/${a.id}`, { method: 'DELETE' });
    toast(hg.auto.deleted); navigate('/automations');
  });
  const removeStep = (step: AutomationStep) => run(async () => {
    const out = await api<{ automation: AutomationView }>(`/api/automations/${a.id}/steps/${step.id}${insideOf(steps, step.id).length > 0 ? '?inside=1' : ''}`, { method: 'DELETE' });
    apply(out.automation); close(); toast(hf.step.removed);
  });
  /** What could not be copied is said with it. */
  const copied = (said: string, out: Pick<CopyOutcome, 'droppedFiles' | 'droppedConditions'>) => toast([said, ...droppedSentences(out)].join(' '));
  const duplicate = () => run(async () => {
    const out = await api<Dropped & { automation: AutomationView }>(`/api/automations/${a.id}/duplicate`, { method: 'POST' });
    copied(hf.copy.done, out); navigate(`/automations/${out.automation.id}`);
  });
  /** The copy happens at the same moment as the step itself, so how long to wait before it is asked at once. */
  const duplicateStep = (step: AutomationStep) => run(async () => {
    const out = await api<Dropped & { automation: AutomationView; stepId: string }>(`/api/automations/${a.id}/steps/${step.id}/duplicate`, { method: 'POST' });
    apply(out.automation); copied(step.kind === 'check' && insideOf(steps, step.id).length > 0 ? hf.step.duplicatedWay : hf.step.duplicated, out);
    show({ kind: 'wait', step: out.automation.steps.find((s) => s.id === out.stepId)! });
  });
  const place = (stepId: string, body: MoveBody, then: (next: AutomationView) => void) => run(async () => {
    const next = await saveAutomation(`/api/automations/${a.id}/steps/${stepId}`, body);
    land.current = stepId; apply(next); setMoving(null); then(next);
  });
  const movingStep = active ? null : steps.find((s) => s.id === moving) ?? null;
  /** What was sent to somebody is kept, and so is a condition with such a message inside. */
  const removable = (s: AutomationStep) => ![s, ...insideOf(steps, s.id)].some((x) => x.kind === 'message' && x.sent > 0);

  const details = (s: AutomationStep) => (s.kind !== 'message' ? null : (
      <>
        {s.designed || s.lintStatus === 'warn' ? (
          <p className="timeline__meta">
            {s.designed ? <span className="chip-neutral">{hg.auto.designed}</span> : null}
            {s.lintStatus === 'warn' ? <span className="chip-neutral chip-neutral--warn">{hg.auto.hasWarnings}</span> : null}
          </p>
        ) : null}
        {s.heldUntil ? <p className="timeline__held">{he.interpolate(hg.auto.held, { when: formatDateTime(s.heldUntil) }).join('')}</p> : null}
      </>
    ));
  const notes = triggerNotes(a).map((n) => <p key={n} className="footnote">{n}</p>);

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
      {error && dialog === null && movingStep === null ? <InfoStrip tone="warn"><p role="alert">{error}</p></InfoStrip> : null}

      {view === 'map' ? null : (
        <>
          <section className="card trigger-card" aria-labelledby="trigger-h">
            <div>
              <h2 id="trigger-h" className="trigger-card__title">{hg.auto.triggerTitle}</h2>
              <p className="trigger-card__sentence">{triggerSentence(a.trigger)}</p>
              <p className="footnote">{triggerWho(a)}</p>
              {notes}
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
        </>
      )}

      <section className="section" aria-labelledby="steps-h">
        <div className="flow-head">
          <h2 id="steps-h" className="section__title">{hf.flow.title}</h2>
          <div className="flow-views" role="group" aria-label={hf.map.viewLabel}>
            {(['map', 'list'] as const).map((v) => (
              <Button key={v} variant={view === v ? 'secondary' : 'quiet'} size="sm" aria-pressed={view === v} onClick={() => look(v)}>{v === 'map' ? hf.map.asMap : hf.map.asList}</Button>
            ))}
          </div>
        </div>
        <p className="section__description">{view === 'map' ? (active ? `${hf.flow.locked} ${hf.map.watch}` : hf.map.help) : active ? hf.flow.locked : hf.flow.help}</p>
        {view === 'map' ? <><p className="footnote">{triggerWho(a)}</p>{notes}</> : null}
        {view === 'map' && a.activatedAt !== null ? <p className="footnote">{hg.auto.triggerFixed}</p> : null}
        {error && movingStep !== null ? <InfoStrip tone="warn"><p role="alert">{error}</p></InfoStrip> : null}
        {undo ? (
          <InfoStrip tone="info">
            <div className="flow-undo" role="status">
              <p>{undo.said}</p>
              <Button variant="secondary" size="sm" loading={busy} onClick={() => void place(undo.stepId, undo.body, () => toast(hf.map.undone))}>{hf.map.undo}</Button>
            </div>
          </InfoStrip>
        ) : null}
        {active && stopped ? <StoppedNote why={stopped} /> : null}
        {active && q.data?.heldBy ? <InfoStrip tone="info"><p>{hf.flow.waitsFor(bareName(q.data.heldBy.subject))}</p></InfoStrip> : null}
        {a.trigger.broken ? <InfoStrip tone="warn"><p>{a.activatedAt === null ? hf.copy.startGone : hf.copy.startGoneFixed}</p></InfoStrip> : null}
        {ran ? (
          <ul className="flow-people">
            <li>{hf.flow.now(a.people.active)}</li><li>{hf.flow.finished(a.people.finished)}</li><li>{hf.flow.leftAll(a.people.left)}</li>
          </ul>
        ) : null}
        {view === 'map' ? (
          <FlowMap
            automation={a} numbers={ran} editable={!active} moving={movingStep} details={details}
            onOpen={(s) => show(active ? { kind: 'read', step: s } : { kind: 'step', step: s, place: null, side: true })}
            onAdd={(slot) => show({ kind: 'step', step: null, place: slot.parentId !== null && slot.path !== null ? { parentId: slot.parentId, path: slot.path } : null, slot, side: true })}
            onWait={(s) => show({ kind: 'wait', step: s })}
            onPlace={(slot) => {
              if (!movingStep) return;
              const back = placeBody(steps, movingStep);
              void place(movingStep.id, moveBody(steps, movingStep, slot), (next) => setUndo({ stepId: movingStep.id, body: back,
                said: hf.map.moved(lasting(next.steps.find((s) => s.id === movingStep.id)?.delayMinutes ?? 0)) }));
            }}
            onStopMoving={() => { land.current = moving; setMoving(null); }}
            start={<MapNode kind="start" title={hg.auto.triggerTitle} action={!active && a.activatedAt === null ? { label: hg.auto.changeTrigger, onClick: () => show({ kind: 'trigger' }) } : null}><p>{triggerSentence(a.trigger)}</p></MapNode>}
            foot={(
              <div className="map-foot">
                <MapNode kind="aside" title={hf.exits.title} action={active ? null : { label: hf.exits.change, onClick: () => show({ kind: 'exits' }) }}><ExitList automation={a} /></MapNode>
                {repeats(a) ? (
                  <MapNode kind="aside" title={hf.repeat.title} action={active ? null : { label: hf.exits.change, onClick: () => show({ kind: 'repeat' }) }}>
                    <p>{hf.repeat.is(a.repeatMonths, a.trigger.kind)}</p>
                    {a.trigger.byDate && a.repeatMonths === null ? <p className="map-note">{hf.repeat.dateOnce}</p> : null}
                  </MapNode>
                ) : null}
              </div>
            )}
          />
        ) : (
          <FlowView
            automation={a} numbers={ran} start={triggerSentence(a.trigger)}
            details={details}
            actions={(s) => {
              if (active && s.kind !== 'message') return null;
              const title = stepTitle(s);
              const isMessage = s.kind === 'message';
              return (
                <div className="timeline__actions">
                  {isMessage && !active ? <Link className="btn btn--secondary btn--sm" to={composerLink(s.id, a.id)} aria-label={`${hg.auto.edit}: ${title}`}>{hg.auto.edit}</Link> : null}
                  {isMessage && (s.sent > 0 || active) ? <Link className="btn btn--quiet btn--sm" to={`/broadcasts/${s.id}`} aria-label={`${hg.auto.report}: ${title}`}>{hg.auto.report}</Link> : null}
                  {active ? null : (
                    <>
                      <Button variant={isMessage ? 'quiet' : 'secondary'} size="sm" aria-label={`${isMessage ? hg.auto.changeDelay : hf.step.edit}: ${title}`}
                        onClick={() => show({ kind: 'step', step: s, place: null })}>{isMessage ? hg.auto.changeDelay : hf.step.edit}</Button>
                      <Button variant="quiet" size="sm" aria-label={`${hf.step.duplicate}: ${title}`} onClick={() => void duplicateStep(s)}>{hf.step.duplicate}</Button>
                      {removable(s) ? <Button variant="quiet" size="sm" aria-label={`${hf.step.remove}: ${title}`} onClick={() => show({ kind: 'remove', step: s })}>{hf.step.remove}</Button> : null}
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
        )}
      </section>

      <div className="head-actions">
        <Button variant="quiet" onClick={() => { setError(null); setDialog({ kind: 'rename' }); }}>{hg.auto.rename}</Button>
        <Button variant="quiet" loading={busy} onClick={() => void duplicate()}>{hf.copy.open}</Button>
        {active || !owner ? null : <Button variant="destructive" onClick={() => { setError(null); setDialog({ kind: 'delete' }); }}>{hg.auto.delete}</Button>}
      </div>

      <ActivateDialog
        automation={a} stopped={stopped} alsoOn={q.data?.alsoOn ?? []} open={dialog?.kind === 'activate'} onClose={close}
        onDone={(next) => { apply(next); setDialog(null); toast(hg.auto.activated); }}
        onStale={q.refetch}
      />
      <RenameDialog a={a} open={dialog?.kind === 'rename'} onClose={close} onSaved={(n) => { apply(n); setDialog(null); }} />
      <TriggerDialog a={a} open={dialog?.kind === 'trigger'} onClose={close} onSaved={(n) => { apply(n); setDialog(null); }} />
      <StepDialog a={a} open={dialog?.kind === 'step'} step={dialog?.kind === 'step' ? dialog.step : null} place={dialog?.kind === 'step' ? dialog.place : null} onClose={close}
        slot={dialog?.kind === 'step' ? dialog.slot ?? null : null} side={dialog?.kind === 'step' && dialog.side === true}
        more={dialog?.kind === 'step' && dialog.side && dialog.step ? <StepMore a={a} step={dialog.step} removable={removable(dialog.step)} onMove={(s) => { close(); setMoving(s.id); }} onDuplicate={(s) => void duplicateStep(s)} onRemove={(s) => show({ kind: 'remove', step: s })} /> : null}
        onSaved={(n) => { if (n.steps.length > steps.length) toast(hf.step.added); apply(n); setDialog(null); }} />
      <WaitDialog a={a} step={dialog?.kind === 'wait' ? dialog.step : null} onClose={close} onSaved={(n) => { apply(n); setDialog(null); }} />
      <Modal open={dialog?.kind === 'read'} side title={hf.map.details} onClose={close} footer={<Button variant="secondary" onClick={close}>{hg.auto.close}</Button>}>
        {dialog?.kind === 'read' ? <StepReading a={a} step={dialog.step} /> : null}
      </Modal>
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
        {dialog?.kind === 'remove' ? (
          <>
            <p>{hf.step.removeConfirm(stepTitle(dialog.step))}</p>
            {insideOf(steps, dialog.step.id).length > 0 ? <p>{hf.map.removeWay(insideOf(steps, dialog.step.id).length)}</p> : dialog.step.kind === 'message' ? <p>{hf.map.removeMessage}</p> : null}
          </>
        ) : null}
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

/** Under the form in the panel: things done at once. */
function StepMore({ a, step: s, removable, onMove, onDuplicate, onRemove }: { onDuplicate: (s: AutomationStep) => void; a: AutomationView; step: AutomationStep; removable: boolean; onMove: (s: AutomationStep) => void; onRemove: (s: AutomationStep) => void }) {
  return (
    <>
      {s.broadcastId ? <StepContent broadcastId={s.broadcastId} /> : null}
      <div className="panel-actions" data-leaves>
        {s.kind === 'message' ? <Link className="btn btn--secondary btn--sm" to={composerLink(s.id, a.id)}>{hf.map.writeMail}</Link> : null}
        {s.kind === 'message' && s.sent > 0 ? <Link className="btn btn--quiet btn--sm" to={`/broadcasts/${s.id}`}>{hg.auto.report}</Link> : null}
        {a.steps.length > 1 ? <Button variant="secondary" size="sm" type="button" onClick={() => onMove(s)}>{hf.map.move}</Button> : null}
        <Button variant="secondary" size="sm" type="button" onClick={() => onDuplicate(s)}>{hf.step.duplicate}</Button>
        {removable ? <Button variant="quiet" size="sm" type="button" onClick={() => onRemove(s)}>{hf.step.remove}</Button> : <p className="footnote">{hf.map.keptSent}</p>}
      </div>
    </>
  );
}

/** While it is on: what the step is and how many people went through it. */
function StepReading({ a, step: s }: { a: AutomationView; step: AutomationStep }) {
  return (
    <>
      <p><strong>{stepTitle(s)}</strong></p>
      <p>{delayLabel(s.delayMinutes)}</p>
      {s.note ? <p>{hf.step.noteIs(s.note)}</p> : null}
      {a.activatedAt !== null ? <StepNumbers step={s} /> : null}
      {s.broadcastId ? <><StepContent broadcastId={s.broadcastId} /><p><Link className="btn btn--secondary btn--sm" to={`/broadcasts/${s.id}`}>{hg.auto.report}</Link></p></> : null}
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
