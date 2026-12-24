/**
 * apps/web/src/components/automation.tsx — what both automation screens share: delays in human words,
 * the trigger sentence and picker, and the refusal texts.
 */
import { useCallback, useEffect, useId, useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import { Field } from './primitives.tsx';
import { main as he } from '../i18n/index.ts';
import { growth as hg } from '../i18n/index.ts';
import { flows as hf } from '../i18n/index.ts';
import { formatWall, wallToIso, wallClock } from '../lib/design.ts';
import { codeOf, fallbackMessage } from '../lib/ft2.ts';
import { formatDateTime, plural } from '../lib/format.ts';
import { useQuery } from '../lib/hooks.tsx';
import { useAccess } from '../lib/access.ts';
import type { AutomationView, DateFieldOption, FilesListResponse, GroupView, TriggerKind } from '../lib/api.ts';

/** A stable identity for a callback. `Modal` re-runs its focus effect when `onClose` changes, which would
 * pull focus out of a field on every keystroke. */
export function useStable<A extends unknown[]>(fn: (...args: A) => void): (...args: A) => void {
  const ref = useRef(fn);
  useEffect(() => { ref.current = fn; });
  return useCallback((...args: A) => ref.current(...args), []);
}

// ---- delays -----------------------------------------------------------------------------------

export type DelayUnit = 'minutes' | 'hours' | 'days';
export const UNIT_MINUTES: Record<DelayUnit, number> = { minutes: 1, hours: 60, days: 1440 };
export const MAX_DELAY_MINUTES = 525_600;

/** The largest unit that says the number exactly. */
export function splitDelay(minutes: number): { amount: number; unit: DelayUnit } {
  if (minutes > 0 && minutes % 1440 === 0) return { amount: minutes / 1440, unit: 'days' };
  if (minutes > 0 && minutes % 60 === 0) return { amount: minutes / 60, unit: 'hours' };
  return { amount: minutes, unit: 'minutes' };
}

/** `null` = not a whole number inside the server's range. */
export function joinDelay(amount: string, unit: DelayUnit): number | null {
  if (!/^\s*\d+\s*$/.test(amount)) return null;
  const n = Number(amount) * UNIT_MINUTES[unit];
  return n <= MAX_DELAY_MINUTES ? n : null;
}

/** "מיד", "אחרי יומיים", "אחרי יום ושעתיים" — counted from the trigger. */
export function delayLabel(minutes: number): string {
  if (minutes <= 0) return hg.auto.immediately;
  const d = Math.floor(minutes / 1440);
  const h = Math.floor((minutes % 1440) / 60);
  const m = minutes % 60;
  return hf.afterDelay(d, h, m);
}

// ---- trigger ----------------------------------------------------------------------------------

export function triggerSentence(t: AutomationView['trigger']): string {
  switch (t.kind) {
    case 'subscribed': return hg.auto.sentenceSubscribed;
    case 'joined_group': return he.interpolate(hg.auto.sentenceGroup, { name: t.groupName ?? hg.auto.triggerGone }).join('');
    case 'file_requested': return he.interpolate(hg.auto.sentenceFile, { name: t.fileName ?? hg.auto.triggerGone }).join('');
    case 'any_file_requested': return hf.trigger.sentenceAnyFile;
    case 'fixed_date': return hf.trigger.sentenceDate(t.at === null ? null : formatWall(t.at));
    case 'yearly_date': return hf.trigger.sentenceYearly(t.fieldName);
  }
}
/** Who it reaches, under the sentence. */
/** A start that is itself a date has its own answer to "again". */
export const repeats = (a: AutomationView): boolean => a.trigger.kind !== 'fixed_date' && a.trigger.kind !== 'yearly_date';
export const triggerWho = (a: AutomationView): string => (a.trigger.kind === 'fixed_date' ? hf.trigger.dateWho(a.activatedAt === null ? a.trigger.people : null)
  : a.activatedAt === null ? hg.auto.onlyNew : hg.auto.onlyRecent);

export function autoMessage(err: unknown): string {
  const code = codeOf(err);
  return (code && (hg.auto.errors[code] ?? hf.errors[code])) || fallbackMessage(err, he.errors.saveFailed);
}

export type TriggerDraft = { kind: TriggerKind; groupId: string; fileId: string; date: string; time: string; fieldId: string };
export const emptyTrigger: TriggerDraft = { kind: 'subscribed', groupId: '', fileId: '', date: '', time: '09:00', fieldId: '' };
const triggerAt = (t: TriggerDraft): string | null => wallToIso(t.date, t.time);
/** `null` when complete; otherwise what is missing, in words. */
export function triggerProblem(t: TriggerDraft, now = Date.now()): string | null {
  switch (t.kind) {
    case 'subscribed': case 'any_file_requested': return null;
    case 'joined_group': return t.groupId === '' ? hg.auto.errors['automation_trigger_invalid']! : null;
    case 'file_requested': return t.fileId === '' ? hg.auto.errors['automation_trigger_invalid']! : null;
    case 'fixed_date': { const at = triggerAt(t); return at === null || Date.parse(at) <= now ? hf.trigger.dateNeeded : null; }
    case 'yearly_date': return t.fieldId === '' ? hg.auto.errors['automation_trigger_invalid']! : null;
  }
}
export const triggerBody = (t: TriggerDraft) => ({
  kind: t.kind, groupId: t.kind === 'joined_group' ? t.groupId : null, fileId: t.kind === 'file_requested' ? t.fileId : null,
  ...(t.kind === 'fixed_date' ? { at: triggerAt(t) } : {}), ...(t.kind === 'yearly_date' ? { fieldId: t.fieldId } : {}),
});
export function triggerDraft(t: AutomationView['trigger']): TriggerDraft {
  const wall = t.at === null ? { date: '', time: '09:00' } : wallClock(new Date(t.at));
  return { kind: t.kind, groupId: t.groupId ?? '', fileId: t.fileId ?? '', date: wall.date, time: wall.time, fieldId: t.fieldId ?? '' };
}

export const usableGroups = (groups: readonly GroupView[]): GroupView[] => groups.filter((g) => g.ownerSaved && g.archivedAt === null);

/** `only` fixes the kind (a recipe already decided it) and leaves just its target to choose. */
export function TriggerPicker({ value, onChange, only, dateFields }: {
  value: TriggerDraft; onChange: (t: TriggerDraft) => void; only?: boolean;
  /** The yearly trigger is offered only when there is a date field to start from. */
  dateFields: readonly DateFieldOption[];
}) {
  const kinds: { key: TriggerKind; label: string }[] = [
    { key: 'subscribed', label: hg.auto.trigger.subscribed }, { key: 'joined_group', label: hg.auto.trigger.joined_group },
    { key: 'file_requested', label: hg.auto.trigger.file_requested }, { key: 'any_file_requested', label: hf.trigger.any_file_requested },
    { key: 'fixed_date', label: hf.trigger.fixed_date }, ...(dateFields.length > 0 ? [{ key: 'yearly_date' as const, label: hf.trigger.yearly_date }] : []),
  ];
  const name = useId();
  const may = useAccess();
  const groups = useQuery<{ groups: GroupView[] }>(value.kind === 'joined_group' ? '/api/groups' : null);
  const files = useQuery<FilesListResponse>(value.kind === 'file_requested' ? '/api/files' : null);
  const groupList = usableGroups(groups.data?.groups ?? []);
  const fileList = (files.data?.files ?? []).filter((f) => f.status === 'active');

  return (
    <div className="trigger-picker">
      {only ? null : (
        <fieldset className="choice-set">
          <legend>{hg.auto.triggerLegend}</legend>
          {kinds.map(({ key: k, label }) => (
            <label key={k} className={`choice${value.kind === k ? ' is-chosen' : ''}`}>
              <input type="radio" name={name} checked={value.kind === k} onChange={() => onChange({ ...emptyTrigger, kind: k })} />
              <span>{label}</span>
            </label>
          ))}
          {dateFields.length === 0 ? <p className="footnote">{hf.trigger.noFields} {may.people ? <Link to="/subscribers/fields">{hf.trigger.goFields}</Link> : null}</p> : null}
        </fieldset>
      )}
      {value.kind === 'joined_group' ? (
        <>
          <SelectField label={hg.auto.groupLabel} value={value.groupId} onChange={(v) => onChange({ ...value, groupId: v })}
            options={groupList.map((g) => ({ value: g.id, label: g.name }))} />
          {groups.data && groupList.length === 0 ? <p className="footnote">{hg.auto.noGroups} {may.people ? <Link to="/subscribers/groups">{hg.auto.goGroups}</Link> : null}</p> : null}
        </>
      ) : null}
      {value.kind === 'file_requested' ? (
        <>
          <SelectField label={hg.auto.fileLabel} value={value.fileId} onChange={(v) => onChange({ ...value, fileId: v })}
            options={fileList.map((f) => ({ value: f.id, label: f.name }))} />
          {files.data && fileList.length === 0 ? <p className="footnote">{hg.auto.noFiles} {may.files ? <Link to="/files">{hg.auto.goFiles}</Link> : null}</p> : null}
        </>
      ) : null}
      {value.kind === 'fixed_date' ? (
        <div className="schedule__when">
          <label className="field"><span className="field__label">{hf.trigger.dateLabel}</span>
            <input type="date" className="input" value={value.date} min={wallClock(Date.now()).date} onChange={(e) => onChange({ ...value, date: e.currentTarget.value })} />
          </label>
          <label className="field"><span className="field__label">{hf.trigger.timeLabel}</span>
            <input type="time" className="input" value={value.time} onChange={(e) => onChange({ ...value, time: e.currentTarget.value })} />
          </label>
          <p className="footnote schedule__zone">{triggerAt(value) ? `${formatDateTime(triggerAt(value)!)}. ` : ''}{hf.trigger.zone}</p>
        </div>
      ) : null}
      {value.kind === 'yearly_date' ? (
        <SelectField label={hf.trigger.fieldLabel} value={value.fieldId} onChange={(v) => onChange({ ...value, fieldId: v })}
          options={dateFields.map((f) => ({ value: f.id, label: f.name }))} />
      ) : null}
    </div>
  );
}

export function SelectField({
  label, value, onChange, options, placeholder = hg.auto.choose,
}: { label: string; value: string; onChange: (v: string) => void; options: { value: string; label: string }[]; placeholder?: string | null }) {
  return (
    <Field label={label}>
      {({ id }) => (
        <select id={id} className="input select" value={value} onChange={(e) => onChange(e.currentTarget.value)}>
          {placeholder === null ? null : <option value="">{placeholder}</option>}
          {options.map((o) => <option key={o.value} value={o.value}>{o.label}</option>)}
        </select>
      )}
    </Field>
  );
}

/** A delay as a number and a unit. Keeps its own text so a half-typed number is not rewritten. */
export function useDelayInput(initialMinutes: number) {
  const start = splitDelay(initialMinutes);
  const [amount, setAmount] = useState(String(start.amount));
  const [unit, setUnit] = useState<DelayUnit>(initialMinutes === 0 ? 'days' : start.unit);
  const reset = useCallback((m: number) => {
    const s = splitDelay(m); setAmount(String(s.amount)); setUnit(m === 0 ? 'days' : s.unit);
  }, []);
  return { amount, unit, setAmount, setUnit, minutes: joinDelay(amount, unit), reset };
}

export function DelayInput({ state }: { state: ReturnType<typeof useDelayInput> }) {
  return (
    <fieldset className="delay-input">
      <legend>{hg.auto.delayLabel}</legend>
      <div className="delay-input__row">
        <label>
          <span className="visually-hidden">{hg.auto.delayAmount}</span>
          <input className="input delay-input__amount" inputMode="numeric" dir="ltr" value={state.amount}
            aria-invalid={state.minutes === null || undefined} onChange={(e) => state.setAmount(e.currentTarget.value)} />
        </label>
        <label>
          <span className="visually-hidden">{hg.auto.delayUnit}</span>
          <select className="input select" value={state.unit} onChange={(e) => state.setUnit(e.currentTarget.value as DelayUnit)}>
            {(['minutes', 'hours', 'days'] as const).map((u) => <option key={u} value={u}>{hg.auto.units[u]}</option>)}
          </select>
        </label>
      </div>
      {state.minutes === null
        ? <p className="field__error" role="alert">{hg.auto.delayBad}</p>
        : <p className="field__help" aria-live="polite">{state.minutes === 0 ? hg.auto.delayZeroHelp : delayLabel(state.minutes)}</p>}
    </fieldset>
  );
}

export const messageCount = (n: number): string => (n === 0 ? hg.auto.noMessages : plural(n, hg.auto.messages));
/** What a list says about a flow: its messages, or its steps when it does more than send. */
export const flowSize = (steps: readonly { kind: string }[]): string =>
  (steps.every((s) => s.kind === 'message') ? messageCount(steps.length) : hf.flow.steps(steps.length));
