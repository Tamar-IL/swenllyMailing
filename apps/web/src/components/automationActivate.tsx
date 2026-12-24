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
import { autoMessage, delayLabel, orderedSteps, triggerSentence, useStable } from './automation.tsx';
import * as hg from '../i18n/heGrowth.ts';
import * as he from '../i18n/he.ts';
import { api, type ActivateOutcome, type AutomationView, type BroadcastReport, type LintFinding, type StepProblem } from '../lib/api.ts';
import { codeOf } from '../lib/ft2.ts';
import { useQuery } from '../lib/hooks.tsx';

export const composerLink = (broadcastId: string, automationId: string): string =>
  `/broadcasts/new?draft=${broadcastId}&automation=${automationId}`;

/** The lint message is "what · why · fix"; the reader gets the three as one sentence each. */
const findingText = (f: LintFinding): string => f.message.split(' · ').join('. ');

function StepContent({ broadcastId }: { broadcastId: string }) {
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

export function ActivateDialog({
  automation, open, onClose, onDone, onStale,
}: {
  automation: AutomationView; open: boolean; onClose: () => void;
  onDone: (a: AutomationView) => void;
  /** The automation changed under the owner: fetch it again. Nothing was committed. */
  onStale: () => void;
}) {
  const steps = orderedSteps(automation.steps);
  const [ack, setAck] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [problems, setProblems] = useState<StepProblem[]>([]);
  const inFlight = useRef(false);
  const close = useStable(onClose);
  useEffect(() => { if (open) { setAck(false); setError(null); setProblems([]); } }, [open]);

  const warned = problems.filter((p) => p.reason === 'warnings_not_acknowledged');
  const blocking = problems.filter((p) => p.reason !== 'warnings_not_acknowledged');
  const needsAck = warned.length > 0 || steps.some((s) => s.lintStatus === 'warn');
  const numberOf = (id: string): number => steps.findIndex((s) => s.broadcastId === id) + 1;

  const confirm = async () => {
    if (inFlight.current) return;
    inFlight.current = true; setBusy(true); setError(null);
    try {
      const out = await api<ActivateOutcome>(`/api/automations/${automation.id}/activate`, {
        method: 'POST', body: { reviewDigest: automation.reviewDigest, acknowledgeWarnings: needsAck && ack },
      });
      if (out.ok) { onDone(out.automation); return; }
      if (out.reason === 'steps_refused') setProblems(out.problems);
      else setError(out.reason === 'no_steps' ? hg.auto.noStepsReason : out.reason === 'trigger_busy' ? hg.auto.triggerBusy : hg.auto.triggerUnusable);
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
      <h4 className="dialog-sub">{hg.auto.activateWho}</h4>
      <p><strong>{triggerSentence(automation.trigger)}</strong>. {automation.activatedAt === null ? hg.auto.onlyNew : hg.auto.onlyRecent}</p>
      {automation.trigger.kind === 'file_requested' ? <p className="footnote">{hg.auto.fileOnlySubscribers}</p> : null}
      <h4 className="dialog-sub">{hg.auto.activateWhat}</h4>
      <ol className="activate-list">
        {steps.map((s) => (
          <li key={s.broadcastId}>
            <p className="activate-list__line"><span className="timeline__when">{delayLabel(s.delayMinutes)}</span> <UserText value={s.subject} /></p>
            <StepContent broadcastId={s.broadcastId} />
          </li>
        ))}
      </ol>
      <p className="footnote">{hg.auto.activateRest}</p>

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
              <li key={s.broadcastId}>
                <Link to={composerLink(s.broadcastId, automation.id)}>{he.interpolate(hg.auto.fixStep, { n: numberOf(s.broadcastId) }).join('')}</Link>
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
