/**
 * apps/web/src/components/flowView.tsx — an automation drawn as a path, right to left: the start, the steps in the order
 * they happen, a condition with its two ways side by side, and the end. It is an ordered list all the way down, so on a
 * phone and in a screen reader it is read from top to bottom as sentences; nothing here depends on seeing the drawing.
 */
import type { ReactNode } from 'react';
import { UserText } from '../lib/bidi.tsx';
import { delayLabel } from './automation.tsx';
import { shownField } from '../lib/peopleValues.ts';
import { stripSubjectLabel } from '../lib/ft2.ts';
import { flows as hf } from '../i18n/index.ts';
import type { AutomationExit, AutomationStep, AutomationView } from '../lib/api.ts';

export function question(c: NonNullable<AutomationStep['condition']>): string {
  if (c.kind === 'file') return hf.check.file(c.fileName, c.fileId === null);
  return c.kind === 'group' ? hf.check.group(c.groupName) : hf.check.message(c.messageSubject === null ? null : bareName(c.messageSubject));
}
/** What the owner calls it. The advertising label is on every message, so on this screen it is only noise; the review before turning on shows it. */
export const bareName = (subject: string | null): string => stripSubjectLabel(subject ?? '');
/** What a step does, in one line. */
export function stepTitle(s: AutomationStep): string {
  switch (s.kind) {
    case 'message': return bareName(s.subject);
    case 'check': return question(s.condition!);
    case 'add_to_group': return hf.step.addTo(s.groupName);
    case 'remove_from_group': return hf.step.removeFrom(s.groupName);
    case 'move_to_group': return hf.step.moveTo(s.fromGroupName, s.groupName);
    case 'set_field': return hf.step.setTo(s.fieldName, shownField(s.fieldKind ?? 'text', s.fieldValue ?? '') ?? '');
    case 'clear_field': return hf.step.clearOf(s.fieldName);
    case 'notify_owner': return hf.step.notify;
  }
}
export const exitText = (x: AutomationExit): string => (x.kind === 'file' ? hf.exits.file(x.fileName, x.fileId === null) : hf.exits.group(x.groupName));
export const pathWord = (p: 'yes' | 'no'): string => (p === 'yes' ? hf.check.yes : hf.check.no);

/** What started it is no longer so: the server stops for that by itself (`applyExits`). */
function ownExit({ trigger: t }: AutomationView): string | null {
  switch (t.kind) {
    case 'joined_group': return t.movesByItself ? hf.exits.leftByItself : hf.exits.leftGroup;
    case 'left_group': return t.movesByItself ? hf.exits.backByItself : hf.exits.cameBack;
    case 'field_set': return t.value === null ? null : hf.exits.fieldChanged;
    case 'date_offset': return hf.exits.dateChanged;
    case 'quiet': return hf.exits.activeAgain;
    default: return null;
  }
}

export function ExitList({ automation: a }: { automation: AutomationView }) {
  return (
    <ul className="exit-list">
      <li>{hf.exits.always}</li>
      {ownExit(a) ? <li>{ownExit(a)}</li> : null}
      {a.exits.map((x) => <li key={`${x.kind}:${x.fileId ?? x.groupId ?? ''}`}>{exitText(x)}{x.broken ? <strong> {hf.exits.gone}</strong> : null}</li>)}
    </ul>
  );
}

/** Where people are at this step, and why some stopped before it. */
export function StepNumbers({ step: s }: { step: AutomationStep }) {
  const n = hf.flow;
  const stopped = (['file', 'group', 'left_group', 'came_back', 'field_changed', 'date_changed', 'active_again', 'removed'] as const).flatMap((why) => { const c = s.left[why] ?? 0; return c > 0 ? [n.why[why]!(c)] : []; });
  return (
    <ul className="flow-numbers">
      <li>{s.answers ? n.answers(s.answers.yes, s.answers.no) : s.kind === 'message' ? n.sent(s.sent) : n.acted(s.sent)}</li>
      {s.waiting > 0 ? <li>{s.kind === 'message' ? n.waiting(s.waiting) : n.waitingGroup(s.waiting)}</li> : null}
      {s.upcoming > 0 ? <li>{n.upcoming(s.upcoming)}</li> : null}
      {s.skipped > 0 ? <li>{n.skipped(s.skipped)}</li> : null}
      {stopped.length > 0 ? <li className="flow-numbers__left">{n.stopped(stopped)}</li> : null}
    </ul>
  );
}

const ICONS: Record<AutomationStep['kind'], ReactNode> = {
  message: <path d="M3 6h18v12H3zM3 7l9 7 9-7" />,
  check: <path d="M12 3l9 9-9 9-9-9zM10 10a2 2 0 113 1.7c-.7.4-1 .8-1 1.5M12 15.6v.1" />,
  add_to_group: <path d="M9 11a3.5 3.5 0 100-7 3.5 3.5 0 000 7zM3 20c0-3.5 2.5-6 6-6s6 2.5 6 6M18 8v6M15 11h6" />,
  remove_from_group: <path d="M9 11a3.5 3.5 0 100-7 3.5 3.5 0 000 7zM3 20c0-3.5 2.5-6 6-6s6 2.5 6 6M15 11h6" />,
  move_to_group: <path d="M3 8h14M13 4l4 4-4 4M21 16H7M11 12l-4 4 4 4" />,
  set_field: <path d="M4 20h16M5 16l1-4L15.5 2.5l3 3L9 15z" />,
  clear_field: <path d="M8 6h13v12H8l-6-6zM12 9.5l5 5M17 9.5l-5 5" />,
  notify_owner: <path d="M6 16V11a6 6 0 1112 0v5l2 2H4zM10 21h4" />,
};
export const StepIcon = ({ kind }: { kind: AutomationStep['kind'] }) => (
  <svg className={`flow-icon flow-icon--${kind}`} viewBox="0 0 24 24" width="22" height="22" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">{ICONS[kind]}</svg>
);

/** What it points at is gone, said on the step itself: turning on is refused for it. */
export const BrokenNote = ({ step: s }: { step: AutomationStep }) => (s.broken === null ? null : <p className="timeline__held">{hf.step.broken[s.broken]}</p>);

export type FlowViewProps = {
  automation: AutomationView;
  /** Buttons under a step, extra facts inside it, and "add here" at the foot of a path (`null` = the main line). */
  actions?: (s: AutomationStep) => ReactNode;
  details?: (s: AutomationStep) => ReactNode;
  adder?: (at: { parent: AutomationStep; path: 'yes' | 'no' } | null) => ReactNode;
  numbers: boolean;
};

function StepItem({ step: s, view }: { step: AutomationStep; view: FlowViewProps }) {
  const inside = view.automation.steps.filter((x) => x.parentId === s.id);
  return (
    <li className={`flow__item flow__item--${s.kind}`}>
      <div className="flow-card">
        <StepIcon kind={s.kind} />
        <div className="flow-card__body">
          <p className="flow-card__when">{delayLabel(s.delayMinutes)}{s.number === null ? '' : ` · ${hf.flow.messageNumber(s.number)}`}</p>
          <h3 className="flow-card__title">{s.kind === 'message' ? <UserText value={bareName(s.subject)} /> : stepTitle(s)}</h3>
          {s.note ? <p className="flow-card__note">{hf.step.noteIs(s.note)}</p> : null}
          <BrokenNote step={s} />
          {view.details?.(s)}
          {view.numbers ? <StepNumbers step={s} /> : null}
          {view.actions?.(s)}
        </div>
      </div>
      {s.kind === 'check' ? (
        <>
          <div className="flow-paths">
            {(['yes', 'no'] as const).map((p) => {
              const steps = inside.filter((x) => x.path === p);
              const label = p === 'yes' ? hf.check.pathYes : hf.check.pathNo;
              return (
                <div key={p} role="group" className={`flow-path flow-path--${p}`} aria-label={label}>
                  <p className="flow-path__label">{label}</p>
                  {steps.length > 0
                    ? <ol className="flow flow--inner">{steps.map((x) => <StepItem key={x.id} step={x} view={view} />)}</ol>
                    : <p className="flow-path__empty">{hf.check.emptyPath}</p>}
                  {view.adder?.({ parent: s, path: p })}
                </div>
              );
            })}
          </div>
          <p className="flow-rejoin">{hf.check.rejoin}</p>
        </>
      ) : null}
    </li>
  );
}

export function FlowView(view: FlowViewProps & { start: ReactNode }) {
  const main = view.automation.steps.filter((s) => s.parentId === null);
  return (
    <div className="flow-wrap">
      <p className="flow-end"><strong>{hf.flow.start}</strong> <span>{view.start}</span></p>
      {main.length > 0 ? <ol className="flow">{main.map((s) => <StepItem key={s.id} step={s} view={view} />)}</ol> : <p className="flow-empty">{hf.flow.empty}</p>}
      {view.adder ? <div className="flow-add">{view.adder(null)}</div> : null}
      <p className="flow-end"><strong>{hf.flow.end}</strong></p>
    </div>
  );
}
