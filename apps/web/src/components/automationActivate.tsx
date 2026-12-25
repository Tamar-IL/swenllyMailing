/**
 * apps/web/src/components/automationActivate.tsx — the turn-on review: exactly what will be sent and to
 * whom, then the server's own checks. Warnings are acknowledged by a tick, never silently; a refusal names
 * the message and links to it. The commit echoes the digest of what is on screen.
 */
import { useEffect, useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import { Button, Checkbox, Loading, Modal } from './primitives.tsx';
import { InfoStrip } from './status.tsx';
import { UserText } from '../lib/bidi.tsx';
import { autoMessage, delayLabel, triggerSentence, repeats, triggerNotes, triggerWho, useStable } from './automation.tsx';
import { ExitList, StepIcon, pathWord, question, stepTitle } from './flowView.tsx';
import { flows as hf } from '../i18n/index.ts';
import { growth as hg } from '../i18n/index.ts';
import { main as he } from '../i18n/index.ts';
import { api, type ActivateOutcome, type AutomationView, type BroadcastReport, type FlowProblem, type LintFinding, type SendingStop, type StepProblem } from '../lib/api.ts';
import { codeOf } from '../lib/ft2.ts';
import { parentsOf } from '../lib/flow.ts';
import { useQuery } from '../lib/hooks.tsx';

export const composerLink = (broadcastId: string, automationId: string): string =>
  `/broadcasts/new?draft=${broadcastId}&automation=${automationId}`;

/** The lint message is "what · why · fix"; the reader gets the three as one sentence each. */
const findingText = (f: LintFinding): string => {
  const own = he.lintWords(f);
  return own ? [own.what, own.why, own.fix].filter(Boolean).join(' ') : f.message.split(' · ').join('. ');
};

export function StepContent({ broadcastId }: { broadcastId: string }) {
  const [open, setOpen] = useState(false);
  const q = useQuery<BroadcastReport>(open ? `/api/broadcasts/${broadcastId}` : null);
  return (
    <details className="step-content" onToggle={(e) => setOpen((e.currentTarget as HTMLDetailsElement).open)}>
      <summary>{hg.auto.show}</summary>
      {q.loading && !q.data ? <Loading label={he.shell.loading} /> : null}
      {q.error ? <p role="alert">{he.errors.loadFailed}</p> : null}
      {q.data?.design
        ? <iframe className="mail-frame mail-frame--small" sandbox="" src={`/api/broadcasts/${broadcastId}/preview`} title={hg.auto.previewTitle} />
        : q.data ? <p className="step-content__text" dir="auto">{q.data.bodyText}</p> : null}
    </details>
  );
}

/** Why nothing goes out, in the dialog that turns it on and on the page once it is on. */
export const StoppedNote = ({ why }: { why: SendingStop }) => <InfoStrip tone="warn"><p>{hf.flow.halted[why]} {hf.flow.meanwhile}</p></InfoStrip>;

export function ActivateDialog({
  automation, open, onClose, onDone, onStale, stopped, alsoOn,
}: {
  /** Others that are on and start in the same way. */
  alsoOn: readonly string[];
  /** Why its messages would wait if it were on now. */
  stopped: SendingStop | null;
  automation: AutomationView; open: boolean; onClose: () => void;
  onDone: (a: AutomationView) => void;
  /** The automation changed under the owner: fetch it again. Nothing was committed. */
  onStale: () => void;
}) {
  const steps = automation.steps;
  const [ack, setAck] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [problems, setProblems] = useState<StepProblem[]>([]);
  const [flow, setFlow] = useState<FlowProblem[]>([]);
  const inFlight = useRef(false);
  const close = useStable(onClose);
  useEffect(() => { if (open) { setAck(false); setError(null); setProblems([]); setFlow([]); } }, [open]);

  const warned = problems.filter((p) => p.reason === 'warnings_not_acknowledged');
  const blocking = problems.filter((p) => p.reason !== 'warnings_not_acknowledged');
  const needsAck = warned.length > 0 || steps.some((s) => s.lintStatus === 'warn');
  const numberOf = (id: string): number => steps.find((s) => s.broadcastId === id)?.number ?? 0;

  const confirm = async () => {
    if (inFlight.current) return;
    inFlight.current = true; setBusy(true); setError(null); setFlow([]);
    try {
      const out = await api<ActivateOutcome>(`/api/automations/${automation.id}/activate`, {
        method: 'POST', body: { reviewDigest: automation.reviewDigest, acknowledgeWarnings: needsAck && ack },
      });
      if (out.ok) { onDone(out.automation); return; }
      if (out.reason === 'steps_refused') setProblems(out.problems);
      else if (out.reason === 'flow_refused') setFlow(out.problems);
      else setError(out.reason === 'no_steps' ? hf.activate.noSteps : out.reason === 'date_past' ? hf.trigger.datePast : out.reason === 'trigger_busy' ? hg.auto.triggerBusy : hg.auto.triggerUnusable);
    } catch (err) {
      if (codeOf(err) === 'review_changed') { setError(hg.auto.changed); setProblems([]); setAck(false); onStale(); }
      else setError(autoMessage(err));
    } finally { inFlight.current = false; setBusy(false); }
  };

  return (
    <Modal
      open={open} title={hg.auto.activateTitle} onClose={close} width={640}
      footer={(
        <>
          <Button variant="secondary" onClick={close}>{hg.auto.cancel}</Button>
          {needsAck && !ack
            ? <Button variant="primary" disabled disabledReason={hg.auto.warningsTitle}>{hg.auto.activateConfirm}</Button>
            : <Button variant="primary" loading={busy} onClick={() => void confirm()}>{hg.auto.activateConfirm}</Button>}
        </>
      )}
    >
      {/* The review starts being read at its top, not at the button under it. */}
      <h4 className="dialog-sub" tabIndex={-1} data-autofocus>{hg.auto.activateWho}</h4>
      <p><strong>{triggerSentence(automation.trigger)}</strong>. {triggerWho(automation)}</p>
      {triggerNotes(automation).map((n) => <p key={n} className="footnote">{n}</p>)}
      {stopped ? <StoppedNote why={stopped} /> : null}
      {alsoOn.length > 0 ? <InfoStrip tone="warn"><p>{hf.activate.alsoOn(alsoOn)}</p></InfoStrip> : null}
      <h4 className="dialog-sub">{hf.activate.what}</h4>
      <ol className="activate-list">
        {steps.map((s) => {
          const parent = s.parentId === null ? undefined : steps.find((x) => x.id === s.parentId);
          return (
            <li key={s.id} className={parent ? 'activate-list__inner' : undefined}>
              <p className="activate-list__line"><StepIcon kind={s.kind} /> <span className="timeline__when">{delayLabel(s.delayMinutes)}</span></p>
              {parent ? <p className="footnote">{[...parentsOf(steps, s.parentId), s].flatMap((x, i, all) => (i === 0 ? [] : [hf.step.placeIn(pathWord(x.path!), question(all[i - 1]!.condition!))])).join(' · ')}</p> : null}
              <p className="activate-list__what">{s.kind === 'message' ? <UserText value={s.subject} /> : stepTitle(s)}</p>
              {s.note ? <p className="footnote">{hf.step.noteIs(s.note)}</p> : null}
              {s.broadcastId ? <StepContent broadcastId={s.broadcastId} /> : null}
            </li>
          );
        })}
      </ol>
      <h4 className="dialog-sub">{hf.exits.title}</h4>
      <ExitList automation={automation} />
      {repeats(automation) ? <><h4 className="dialog-sub">{hf.repeat.title}</h4><p>{hf.repeat.is(automation.repeatMonths, automation.trigger.kind)}</p>{automation.trigger.byDate && automation.repeatMonths === null ? <InfoStrip tone="warn"><p>{hf.repeat.dateOnce}</p></InfoStrip> : null}</> : null}
      <p className="footnote">{hg.auto.activateRest}</p>

      {flow.length > 0 ? (
        <InfoStrip tone="warn">
          <div role="alert">
            <p><strong>{hg.auto.problemsTitle}</strong></p>
            <ul className="problem-list">
              {flow.map((p) => {
                const at = steps.find((s) => s.id === p.stepId);
                return <li key={`${p.stepId}:${p.code}`}><strong>{at ? stepTitle(at) : p.code === 'repeat_too_long' ? hf.repeat.title : hf.exits.title}</strong>: {p.code === 'loop' ? hf.activate.loop(p.through ?? []) : p.code === 'repeat_too_long' ? hf.repeat.dateMax(p.max ?? 1) : hf.activate.problem[p.code]}</li>;
              })}
            </ul>
          </div>
        </InfoStrip>
      ) : null}
      {blocking.length > 0 ? (
        <InfoStrip tone="warn">
          <div role="alert">
            <p><strong>{hg.auto.problemsTitle}</strong></p>
            <ul className="problem-list">
              {blocking.map((p) => (
                <li key={p.broadcastId}>
                  <p>{he.interpolate(hg.auto.stepNumber, { n: numberOf(p.broadcastId) || p.position }).join('')}: {hg.auto.problem[p.reason]}</p>
                  {p.findings.map((f) => <p key={f.rule} className="footnote">{findingText(f)}</p>)}
                  <Link to={composerLink(p.broadcastId, automation.id)}>{he.interpolate(hg.auto.fixStep, { n: numberOf(p.broadcastId) || p.position }).join('')}</Link>
                  {p.reason === 'labelling_incomplete' ? <> · <Link to="/settings/business">{hg.auto.settingsLink}</Link></> : null}
                </li>
              ))}
            </ul>
          </div>
        </InfoStrip>
      ) : null}

      {needsAck ? (
        <InfoStrip tone="warn">
          <p><strong>{hg.auto.warningsTitle}</strong></p>
          <ul className="problem-list">
            {warned.map((p) => (
              <li key={p.broadcastId}>
                <p>{he.interpolate(hg.auto.stepNumber, { n: numberOf(p.broadcastId) || p.position }).join('')}</p>
                {p.findings.map((f) => <p key={f.rule} className="footnote">{findingText(f)}</p>)}
                <Link to={composerLink(p.broadcastId, automation.id)}>{hg.auto.edit}</Link>
              </li>
            ))}
            {warned.length === 0 ? steps.filter((s) => s.lintStatus === 'warn').map((s) => (
              <li key={s.id}>
                <Link to={composerLink(s.id, automation.id)}>{he.interpolate(hg.auto.fixStep, { n: s.number ?? 0 }).join('')}</Link>
              </li>
            )) : null}
          </ul>
          <Checkbox checked={ack} onChange={setAck} label={hg.auto.ack} />
        </InfoStrip>
      ) : null}
      {error ? <InfoStrip tone="warn"><p role="alert">{error}</p></InfoStrip> : null}
    </Modal>
  );
}
