/**
 * apps/web/src/components/campaigns/Steps.tsx — content, recipients, send: one line that says what is done and what is
 * missing, on a draft's card (links into the composer) and at the top of the composer (jumps on the page).
 */
import { Link } from 'react-router-dom';
import { IconAlert, IconCheck, IconChevron } from '../icons.tsx';
import { campaigns as hc } from '../../i18n/index.ts';
import { firstHour } from '../../i18n/index.ts';
import { useIsOwner } from '../../lib/hooks.tsx';

export const STEP_KEYS = ['content', 'audience', 'send'] as const;
export type StepKey = typeof STEP_KEYS[number];
export type StepsView = {
  content: { done: boolean; missing: string | null };
  audience: { done: boolean; missing: string | null };
  send: { ready: boolean; warnings: number };
};

export const stepAnchor = (key: StepKey): string => `step-${key}`;

/** Bring a step into view and put the keyboard there. */
export function goToStep(key: StepKey): void {
  const node = document.getElementById(stepAnchor(key));
  if (!node) return;
  node.scrollIntoView?.({ block: 'start' });
  node.focus({ preventScroll: true });
}

function lineOf(steps: StepsView, key: StepKey, owner: boolean): { state: 'done' | 'missing' | 'waits'; text: string } {
  if (key === 'send') {
    if (!steps.send.ready) return { state: 'waits', text: hc.steps.sendWaits };
    // An editor's last step is handing it over.
    if (!owner) return { state: 'waits', text: firstHour.handover.step };
    return { state: 'waits', text: steps.send.warnings > 0 ? hc.steps.sendWarnings(steps.send.warnings) : hc.steps.sendReady };
  }
  const s = steps[key];
  return s.done || s.missing === null ? { state: 'done', text: hc.steps.done } : { state: 'missing', text: hc.steps.missing[s.missing] ?? hc.steps.missing['blocked']! };
}

export function CampaignSteps({ steps, hrefOf, compact = false }: { steps: StepsView; hrefOf?: (key: StepKey) => string; compact?: boolean }) {
  const owner = useIsOwner();
  const nameOf = (key: StepKey): string => (key === 'send' && !owner ? firstHour.handover.stepName : hc.steps[key]);
  // The first thing still to do is the one to go to next.
  const next: StepKey = !steps.content.done ? 'content' : !steps.audience.done ? 'audience' : 'send';
  return (
    <ol className={`steps${compact ? ' steps--compact' : ''}`} aria-label={hc.steps.label}>
      {STEP_KEYS.map((key, i) => {
        const { state, text } = lineOf(steps, key, owner);
        const inner = (
          <>
            <span className="steps__mark" aria-hidden>
              {state === 'done' ? <IconCheck size={14} /> : state === 'missing' ? <IconAlert size={14} /> : <span className="num">{i + 1}</span>}
            </span>
            <span className="steps__text">
              <span className="steps__name">{nameOf(key)}</span>
              <span className="steps__state">{text}</span>
            </span>
          </>
        );
        const props = { className: 'steps__link', 'aria-label': hc.steps.aria(nameOf(key), text), ...(key === next ? { 'aria-current': 'step' as const } : {}) };
        return (
          <li key={key} className={`steps__item steps__item--${state}`}>
            {hrefOf ? <Link to={hrefOf(key)} {...props}>{inner}</Link> : <button type="button" {...props} onClick={() => goToStep(key)}>{inner}</button>}
            {i < STEP_KEYS.length - 1 ? <span className="steps__sep" aria-hidden><IconChevron size={14} className="icon-mirror" /></span> : null}
          </li>
        );
      })}
    </ol>
  );
}
