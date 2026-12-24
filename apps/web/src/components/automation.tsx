/**
 * apps/web/src/components/automation.tsx — what both automation screens share: delays in human words,
 * the trigger sentence and picker, the refusal texts, and the three ready recipes.
 */
import { useCallback, useEffect, useId, useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import { Field } from './primitives.tsx';
import * as he from '../i18n/he.ts';
import * as hg from '../i18n/heGrowth.ts';
import { codeOf, fallbackMessage } from '../lib/ft2.ts';
import { plural } from '../lib/format.ts';
import { useQuery } from '../lib/hooks.tsx';
import type { AutomationView, FilesListResponse, GroupView, TriggerKind } from '../lib/api.ts';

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

const FORMS: Record<DelayUnit, { one: string; two: string; many: string }> = {
  days: { one: 'יום', two: 'יומיים', many: '{n} ימים' },
  hours: { one: 'שעה', two: 'שעתיים', many: '{n} שעות' },
  minutes: { one: 'דקה', two: 'שתי דקות', many: '{n} דקות' },
};

/** "מיד", "אחרי יומיים", "אחרי יום ושעתיים" — counted from the trigger. */
export function delayLabel(minutes: number): string {
  if (minutes <= 0) return hg.auto.immediately;
  const d = Math.floor(minutes / 1440);
  const h = Math.floor((minutes % 1440) / 60);
  const m = minutes % 60;
  const parts = [d && plural(d, FORMS.days), h && plural(h, FORMS.hours), m && plural(m, FORMS.minutes)]
    .filter((x): x is string => typeof x === 'string');
  const joined = parts.length === 1 ? parts[0]! : `${parts.slice(0, -1).join(', ')} ו${/^\d/.test(parts.at(-1)!) ? '־' : ''}${parts.at(-1)!}`;
  return `אחרי ${joined}`;
}

/** The order people receive the messages in: by delay, then by when they were added. */
export const orderedSteps = <S extends { delayMinutes: number; position: number }>(steps: readonly S[]): S[] =>
  [...steps].sort((a, b) => a.delayMinutes - b.delayMinutes || a.position - b.position);

// ---- trigger ----------------------------------------------------------------------------------

export function triggerSentence(t: AutomationView['trigger']): string {
  if (t.kind === 'subscribed') return hg.auto.sentenceSubscribed;
  if (t.kind === 'joined_group') return he.interpolate(hg.auto.sentenceGroup, { name: t.groupName ?? hg.auto.triggerGone }).join('');
  return he.interpolate(hg.auto.sentenceFile, { name: t.fileName ?? hg.auto.triggerGone }).join('');
}

export function autoMessage(err: unknown): string {
  const code = codeOf(err);
  return (code && hg.auto.errors[code]) || fallbackMessage(err, he.errors.saveFailed);
}

export type TriggerDraft = { kind: TriggerKind; groupId: string; fileId: string };
export const emptyTrigger: TriggerDraft = { kind: 'subscribed', groupId: '', fileId: '' };
export const triggerComplete = (t: TriggerDraft): boolean =>
  t.kind === 'subscribed' || (t.kind === 'joined_group' ? t.groupId !== '' : t.fileId !== '');
export const triggerBody = (t: TriggerDraft) => ({
  kind: t.kind, groupId: t.kind === 'joined_group' ? t.groupId : null, fileId: t.kind === 'file_requested' ? t.fileId : null,
});

export const usableGroups = (groups: readonly GroupView[]): GroupView[] => groups.filter((g) => g.ownerSaved && g.archivedAt === null);

/** `only` fixes the kind (a recipe already decided it) and leaves just its target to choose. */
export function TriggerPicker({ value, onChange, only }: { value: TriggerDraft; onChange: (t: TriggerDraft) => void; only?: boolean }) {
  const name = useId();
  const groups = useQuery<{ groups: GroupView[] }>(value.kind === 'joined_group' ? '/api/groups' : null);
  const files = useQuery<FilesListResponse>(value.kind === 'file_requested' ? '/api/files' : null);
  const groupList = usableGroups(groups.data?.groups ?? []);
  const fileList = (files.data?.files ?? []).filter((f) => f.status === 'active');

  return (
    <div className="trigger-picker">
      {only ? null : (
        <fieldset className="choice-set">
          <legend>{hg.auto.triggerLegend}</legend>
          {(['subscribed', 'joined_group', 'file_requested'] as const).map((k) => (
            <label key={k} className={`choice${value.kind === k ? ' is-chosen' : ''}`}>
              <input type="radio" name={name} checked={value.kind === k} onChange={() => onChange({ ...emptyTrigger, kind: k })} />
              <span>{hg.auto.trigger[k]}</span>
            </label>
          ))}
        </fieldset>
      )}
      {value.kind === 'joined_group' ? (
        <>
          <SelectField label={hg.auto.groupLabel} value={value.groupId} onChange={(v) => onChange({ ...value, groupId: v })}
            options={groupList.map((g) => ({ value: g.id, label: g.name }))} />
          {groups.data && groupList.length === 0 ? <p className="footnote">{hg.auto.noGroups} <Link to="/subscribers/groups">{hg.auto.goGroups}</Link></p> : null}
        </>
      ) : null}
      {value.kind === 'file_requested' ? (
        <>
          <SelectField label={hg.auto.fileLabel} value={value.fileId} onChange={(v) => onChange({ ...value, fileId: v })}
            options={fileList.map((f) => ({ value: f.id, label: f.name }))} />
          {files.data && fileList.length === 0 ? <p className="footnote">{hg.auto.noFiles} <Link to="/files">{hg.auto.goFiles}</Link></p> : null}
        </>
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

// ---- recipes ----------------------------------------------------------------------------------

export type Recipe = {
  key: keyof typeof hg.auto.recipes;
  trigger: TriggerKind;
  name: string;
  steps: { delayMinutes: number; subject: string; bodyText: string }[];
};

/** Complete, sendable texts: nothing here is a placeholder that could reach a reader by mistake. */
export const RECIPES: readonly Recipe[] = [
  { key: 'welcome', trigger: 'subscribed', name: 'ברוכים הבאים', steps: [
    { delayMinutes: 0, subject: 'ברוכים הבאים', bodyText: 'שלום וברכה,\n\nתודה שהצטרפתם לרשימה. שמחים שאתם כאן.\nנשלח אליכם עדכונים כשיהיה לנו מה לספר.\n\nבברכה' },
    { delayMinutes: 3 * 1440, subject: 'מה תמצאו אצלנו', bodyText: 'שלום,\n\nכמה מילים עלינו: כאן תקבלו עדכונים, הודעות וקבצים, ישר לתיבה שלכם.\nאם יש נושא שמעניין אתכם במיוחד, השיבו למייל הזה וספרו לנו.\n\nבברכה' },
    { delayMinutes: 7 * 1440, subject: 'יש לכם שאלה? אנחנו כאן', bodyText: 'שלום,\n\nכל שאלה או בקשה, פשוט השיבו למייל הזה. התשובה מגיעה אלינו ישירות.\n\nבברכה' },
  ] },
  { key: 'file', trigger: 'file_requested', name: 'מעקב אחרי בקשת קובץ', steps: [
    { delayMinutes: 1440, subject: 'קיבלתם את הקובץ?', bodyText: 'שלום,\n\nביקשתם מאיתנו קובץ, ורצינו לוודא שהוא הגיע כמו שצריך.\nאם לא הגיע, או שלא נפתח, השיבו למייל הזה ונעזור.\n\nבברכה' },
    { delayMinutes: 5 * 1440, subject: 'אפשר לעזור בעוד משהו?', bodyText: 'שלום,\n\nאם משהו בקובץ לא ברור, או שאתם מחפשים מידע נוסף, השיבו למייל הזה.\n\nבברכה' },
  ] },
  { key: 'group', trigger: 'joined_group', name: 'סדרה לקבוצה', steps: [
    { delayMinutes: 0, subject: 'שמחים שהצטרפתם', bodyText: 'שלום,\n\nצירפנו אתכם לקבוצה, ומעתה תקבלו גם את ההודעות המיועדות לה.\n\nבברכה' },
    { delayMinutes: 4 * 1440, subject: 'עוד משהו בשבילכם', bodyText: 'שלום,\n\nנשמח לדעת מה יועיל לכם. השיבו למייל הזה ונשתדל להתאים.\n\nבברכה' },
  ] },
];

export const messageCount = (n: number): string => (n === 0 ? hg.auto.noMessages : plural(n, hg.auto.messages));
