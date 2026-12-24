/**
 * apps/web/src/components/automation.tsx — what both automation screens share: delays in human words,
 * the trigger sentence and picker, and the refusal texts.
 */
import { useCallback, useEffect, useId, useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import { Field, TextField } from './primitives.tsx';
import { main as he } from '../i18n/index.ts';
import { growth as hg } from '../i18n/index.ts';
import { flows as hf } from '../i18n/index.ts';
import { formatWall, wallToIso, wallClock } from '../lib/design.ts';
import { codeOf, fallbackMessage } from '../lib/ft2.ts';
import { people as hp } from '../i18n/index.ts';
import { formatDateTime, plural } from '../lib/format.ts';
import { useQuery } from '../lib/hooks.tsx';
import { useAccess } from '../lib/access.ts';
import { shownField } from '../lib/peopleValues.ts';
import type { FieldList, FieldView } from '../lib/people.ts';
import type { FormList } from '../lib/forms.ts';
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
  return minutes <= 0 ? hg.auto.immediately : hf.afterDelay(...partsOf(minutes));
}
const partsOf = (minutes: number): [number, number, number] => [Math.floor(minutes / 1440), Math.floor((minutes % 1440) / 60), minutes % 60];
/** "יומיים": the length itself; `null` when there is none. */
export const lasting = (minutes: number): string | null => (minutes <= 0 ? null : hf.duration(...partsOf(minutes)));

// ---- trigger ----------------------------------------------------------------------------------

export function triggerSentence(t: AutomationView['trigger']): string {
  switch (t.kind) {
    case 'subscribed': return hg.auto.sentenceSubscribed;
    case 'joined_group': return he.interpolate(hg.auto.sentenceGroup, { name: t.groupName ?? hg.auto.triggerGone }).join('');
    case 'file_requested': return he.interpolate(hg.auto.sentenceFile, { name: t.fileName ?? hg.auto.triggerGone }).join('');
    case 'any_file_requested': return hf.trigger.sentenceAnyFile;
    case 'fixed_date': return hf.trigger.sentenceDate(t.at === null ? null : formatWall(t.at));
    case 'yearly_date': return hf.trigger.sentenceYearly(t.fieldName);
    case 'left_group': return hf.trigger.sentenceLeft(t.groupName);
    case 'field_set': return hf.trigger.sentenceField(t.fieldName, t.value === null ? null : shownField(t.fieldKind ?? 'text', t.value));
    case 'form_confirmed': return hf.trigger.sentenceForm(t.formName);
    case 'date_offset': return hf.trigger.sentenceOffset(t.fieldName, t.days ?? 0);
    case 'quiet': return hf.trigger.sentenceQuiet(t.days ?? 0);
  }
}
/** A start that is itself a date has its own answer to "again". */
export const repeats = (a: AutomationView): boolean => !['fixed_date', 'yearly_date', 'date_offset'].includes(a.trigger.kind);
/** Who it reaches, under the sentence. */
export const triggerWho = (a: AutomationView): string => (a.trigger.kind === 'fixed_date' ? hf.trigger.dateWho(a.activatedAt === null ? a.trigger.people : null)
  : a.activatedAt !== null ? hg.auto.onlyRecent : a.trigger.kind === 'quiet' ? hf.trigger.quietNew
    // A day that is counted from a date reaches people who are on the list already, and says so (`triggerNotes`).
    : a.trigger.kind === 'date_offset' ? hf.trigger.offsetWho : hg.auto.onlyNew);
/** What else is worth knowing about this start before relying on it. */
export function triggerNotes(a: AutomationView): string[] {
  switch (a.trigger.kind) {
    case 'yearly_date': return [hf.trigger.yearlyWho];
    case 'file_requested': case 'any_file_requested': return [hg.auto.fileOnlySubscribers];
    case 'left_group': return [hf.trigger.leftWho];
    case 'field_set': return [hf.trigger.fieldWho];
    case 'form_confirmed': return [hf.trigger.formWho];
    case 'date_offset': return [...(a.activatedAt === null ? [] : [hf.trigger.offsetWho]), ...((a.trigger.days ?? 0) < 0 ? [hf.trigger.offsetRest] : [])];
    case 'quiet': return [hf.trigger.quietWho];
    default: return [];
  }
}

export function autoMessage(err: unknown): string {
  const code = codeOf(err);
  return (code && (hg.auto.errors[code] ?? hf.errors[code])) || fallbackMessage(err, he.errors.saveFailed);
}

export type TriggerDraft = { kind: TriggerKind; groupId: string; fileId: string; date: string; time: string; fieldId: string;
  formId: string; value: string; days: string; side: 'before' | 'on' | 'after' };
export const emptyTrigger: TriggerDraft = { kind: 'subscribed', groupId: '', fileId: '', date: '', time: '09:00', fieldId: '', formId: '', value: '', days: '', side: 'before' };
/** What each start opens with. */
export const startWith = (kind: TriggerKind, days?: number): TriggerDraft => ({ ...emptyTrigger, kind,
  ...(kind === 'date_offset' ? daysDraft(days ?? -7) : kind === 'quiet' ? { days: String(days ?? 180) } : {}) });
const daysDraft = (n: number): Pick<TriggerDraft, 'days' | 'side'> => ({ days: String(Math.abs(n)), side: n < 0 ? 'before' : n === 0 ? 'on' : 'after' });
const DAYS = { date_offset: { min: 1, max: 365 }, quiet: { min: 7, max: 730 } } as const;
const wholeDays = (v: string, { min, max }: { min: number; max: number }): number | null => (/^\s*\d{1,3}\s*$/.test(v) && Number(v) >= min && Number(v) <= max ? Number(v) : null);
const offsetOf = (t: TriggerDraft): number | null => (t.side === 'on' ? 0 : ((n) => (n === null ? null : t.side === 'before' ? -n : n))(wholeDays(t.days, DAYS.date_offset)));
const triggerAt = (t: TriggerDraft): string | null => wallToIso(t.date, t.time);
/** `null` when complete; otherwise what is missing, in words. */
export function triggerProblem(t: TriggerDraft, now = Date.now()): string | null {
  switch (t.kind) {
    case 'subscribed': case 'any_file_requested': return null;
    case 'form_confirmed': return t.formId === '' ? hf.errors['automation_form_not_found']! : null;
    case 'quiet': return wholeDays(t.days, DAYS.quiet) === null ? hf.trigger.daysNeeded(DAYS.quiet.min, DAYS.quiet.max) : null;
    case 'date_offset': return t.fieldId === '' ? hg.auto.errors['automation_trigger_invalid']! : offsetOf(t) === null ? hf.trigger.daysNeeded(DAYS.date_offset.min, DAYS.date_offset.max) : null;
    case 'joined_group': case 'left_group': return t.groupId === '' ? hg.auto.errors['automation_trigger_invalid']! : null;
    case 'file_requested': return t.fileId === '' ? hg.auto.errors['automation_trigger_invalid']! : null;
    case 'fixed_date': { const at = triggerAt(t); return at === null || Date.parse(at) <= now ? hf.trigger.dateNeeded : null; }
    case 'yearly_date': case 'field_set': return t.fieldId === '' ? hg.auto.errors['automation_trigger_invalid']! : null;
  }
}
export const triggerBody = (t: TriggerDraft) => ({
  kind: t.kind, groupId: t.kind === 'joined_group' || t.kind === 'left_group' ? t.groupId : null, fileId: t.kind === 'file_requested' ? t.fileId : null,
  ...(t.kind === 'fixed_date' ? { at: triggerAt(t) } : {}), ...(t.kind === 'yearly_date' || t.kind === 'date_offset' || t.kind === 'field_set' ? { fieldId: t.fieldId } : {}),
  ...(t.kind === 'field_set' ? { value: t.value.trim() || null } : {}), ...(t.kind === 'form_confirmed' ? { formId: t.formId } : {}),
  ...(t.kind === 'date_offset' ? { days: offsetOf(t) } : t.kind === 'quiet' ? { days: wholeDays(t.days, DAYS.quiet) } : {}),
});
export function triggerDraft(t: AutomationView['trigger']): TriggerDraft {
  const wall = t.at === null ? { date: '', time: '09:00' } : wallClock(new Date(t.at));
  return { kind: t.kind, groupId: t.groupId ?? '', fileId: t.fileId ?? '', date: wall.date, time: wall.time, fieldId: t.fieldId ?? '',
    formId: t.formId ?? '', value: shownField(t.fieldKind ?? 'text', t.value ?? '') ?? '', ...(t.kind === 'quiet' ? { days: String(t.days ?? ''), side: 'before' as const } : daysDraft(t.days ?? -7)) };
}

export const usableGroups = (groups: readonly GroupView[]): GroupView[] => groups.filter((g) => g.ownerSaved && g.archivedAt === null);

/** `only` fixes the kind (a recipe already decided it) and leaves just its target to choose. */
export function TriggerPicker({ value, onChange, only, dateFields }: {
  value: TriggerDraft; onChange: (t: TriggerDraft) => void; only?: boolean;
  /** The yearly trigger is offered only when there is a date field to start from. */
  dateFields: readonly DateFieldOption[];
}) {
  const may = useAccess();
  const sections: { title: string; kinds: { key: TriggerKind; label: string }[] }[] = [
    { title: hf.trigger.sections.people, kinds: [
      { key: 'subscribed', label: hg.auto.trigger.subscribed },
      // The forms are the owner's to see, so only the owner can choose one.
      ...(may.owner || value.kind === 'form_confirmed' ? [{ key: 'form_confirmed' as const, label: hf.trigger.form_confirmed }] : []),
      { key: 'joined_group', label: hg.auto.trigger.joined_group }, { key: 'left_group', label: hf.trigger.left_group }] },
    { title: hf.trigger.sections.details, kinds: [
      { key: 'file_requested', label: hg.auto.trigger.file_requested }, { key: 'any_file_requested', label: hf.trigger.any_file_requested }, { key: 'field_set', label: hf.trigger.field_set }] },
    { title: hf.trigger.sections.dates, kinds: [
      { key: 'fixed_date', label: hf.trigger.fixed_date },
      ...(dateFields.length > 0 ? [{ key: 'yearly_date' as const, label: hf.trigger.yearly_date }, { key: 'date_offset' as const, label: hf.trigger.date_offset }] : []),
      { key: 'quiet', label: hf.trigger.quiet }] },
  ];
  const name = useId();
  const groups = useQuery<{ groups: GroupView[] }>(value.kind === 'joined_group' || value.kind === 'left_group' ? '/api/groups' : null);
  const forms = useQuery<FormList>(may.owner && value.kind === 'form_confirmed' ? '/api/forms' : null);
  const fields = useQuery<FieldList>(value.kind === 'field_set' ? '/api/subscriber-fields' : null);
  const files = useQuery<FilesListResponse>(value.kind === 'file_requested' ? '/api/files' : null);
  const groupList = usableGroups(groups.data?.groups ?? []);
  const formList = forms.data?.forms ?? [];
  const fieldList = fields.data?.fields ?? [];
  const fileList = (files.data?.files ?? []).filter((f) => f.status === 'active');

  return (
    <div className="trigger-picker">
      {only ? null : (
        <fieldset className="choice-set">
          <legend>{hg.auto.triggerLegend}</legend>
          {sections.map((s) => (
            <div key={s.title} role="group" aria-label={s.title} className="choice-set__part">
              <p className="choice-set__title" aria-hidden>{s.title}</p>
              {s.kinds.map(({ key: k, label }) => (
                <label key={k} className={`choice${value.kind === k ? ' is-chosen' : ''}`}>
                  <input type="radio" name={name} checked={value.kind === k} onChange={() => onChange(startWith(k))} />
                  <span>{label}</span>
                </label>
              ))}
            </div>
          ))}
          {dateFields.length === 0 ? <p className="footnote">{hf.trigger.noFields} {may.people ? <Link to="/subscribers/fields">{hf.trigger.goFields}</Link> : null}</p> : null}
        </fieldset>
      )}
      {value.kind === 'joined_group' || value.kind === 'left_group' ? (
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
      {value.kind === 'yearly_date' || value.kind === 'date_offset' ? (
        <SelectField label={hf.trigger.fieldLabel} value={value.fieldId} onChange={(v) => onChange({ ...value, fieldId: v })}
          options={dateFields.map((f) => ({ value: f.id, label: f.name }))} />
      ) : null}
      {value.kind === 'date_offset' ? (
        <>
          <SelectField label={hf.trigger.sideLabel} placeholder={null} value={value.side} onChange={(v) => onChange({ ...value, side: v as TriggerDraft['side'] })}
            options={(['before', 'on', 'after'] as const).map((k) => ({ value: k, label: hf.trigger.sides[k]! }))} />
          {value.side === 'on' ? null : <DaysField label={hf.trigger.daysLabel} value={value.days} onChange={(days) => onChange({ ...value, days })} />}
          <p className="footnote">{hf.trigger.offsetWho} {value.side === 'before' ? hf.trigger.offsetRest : null}</p>
        </>
      ) : null}
      {value.kind === 'quiet' ? (
        <>
          <DaysField label={hf.trigger.quietLabel} value={value.days} onChange={(days) => onChange({ ...value, days })} />
          <p className="footnote">{hf.trigger.quietNew} {hf.trigger.quietWho}</p>
        </>
      ) : null}
      {value.kind === 'form_confirmed' ? (
        <>
          {may.owner ? <SelectField label={hf.trigger.formLabel} value={value.formId} onChange={(v) => onChange({ ...value, formId: v })} options={formList.map((f) => ({ value: f.id, label: f.name }))} />
            : <p>{hf.trigger.formOwner}</p>}
          {forms.data && formList.length === 0 ? <p className="footnote">{hf.trigger.noForms} <Link to="/subscribers/forms">{hf.trigger.goForms}</Link></p> : null}
          <p className="footnote">{hf.trigger.formWho}</p>
        </>
      ) : null}
      {value.kind === 'field_set' ? (
        <>
          <SelectField label={hf.trigger.anyFieldLabel} value={value.fieldId} onChange={(v) => onChange({ ...value, fieldId: v, value: '' })} options={fieldList.map((f) => ({ value: f.id, label: f.name }))} />
          {fields.data && fieldList.length === 0 ? <p className="footnote">{hf.trigger.noAnyFields} {may.people ? <Link to="/subscribers/fields">{hf.trigger.goFields}</Link> : null}</p> : null}
          {value.fieldId === '' ? null
            : <TextField label={hf.trigger.valueLabel} help={hf.trigger.valueHelp} value={value.value} maxLength={200} {...typing(fieldList.find((f) => f.id === value.fieldId)?.kind)} onChange={(e) => onChange({ ...value, value: e.currentTarget.value })} />}
          <p className="footnote">{hf.trigger.fieldWho}</p>
        </>
      ) : null}
      {value.kind === 'left_group' ? <p className="footnote">{hf.trigger.leftWho}</p> : null}
    </div>
  );
}

/** How a value of this kind is typed: day first in a date, digits in a number. */
export const typing = (kind: FieldView['kind'] | undefined) => (kind === 'date' ? { placeholder: hp.profile.datePlaceholder, inputMode: 'decimal' as const, dir: 'ltr' as const }
  : kind === 'number' ? { inputMode: 'decimal' as const, dir: 'ltr' as const } : {});
const DaysField = ({ label, value, onChange }: { label: string; value: string; onChange: (v: string) => void }) => (
  <TextField label={label} inputMode="numeric" dir="ltr" maxLength={3} value={value} onChange={(e) => onChange(e.currentTarget.value)} />
);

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

/** `says` replaces the line under it, for a wait that is not counted from the start. */
export function DelayInput({ state, label = hg.auto.delayLabel, says }: { state: ReturnType<typeof useDelayInput>; label?: string; says?: (minutes: number) => string }) {
  return (
    <fieldset className="delay-input">
      <legend>{label}</legend>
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
        : <p className="field__help" aria-live="polite">{says ? says(state.minutes) : state.minutes === 0 ? hg.auto.delayZeroHelp : delayLabel(state.minutes)}</p>}
    </fieldset>
  );
}

export const messageCount = (n: number): string => (n === 0 ? hg.auto.noMessages : plural(n, hg.auto.messages));
/** What a list says about a flow: its messages, or its steps when it does more than send. */
export const flowSize = (steps: readonly { kind: string }[]): string =>
  (steps.every((s) => s.kind === 'message') ? messageCount(steps.length) : hf.flow.steps(steps.length));
