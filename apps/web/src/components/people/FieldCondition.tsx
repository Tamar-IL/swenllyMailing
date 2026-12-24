/**
 * apps/web/src/components/people/FieldCondition.tsx — "field · condition · value", one editor for the list's filter and
 * for a smart group's rule. What can be asked depends on the field's kind, so the choices change with the field.
 */
import type { FieldKind } from '../../i18n/hePeople.ts';
import { SelectField } from '../automation.tsx';
import { TextField } from '../primitives.tsx';
import { needsValue, type FieldFilter, type FieldView } from '../../lib/people.ts';
import { formatIsoDay } from '../../lib/peopleValues.ts';
import { people as t } from '../../i18n/index.ts';

const FIRST_OP: Record<FieldKind, string> = { text: 'is', number: 'eq', date: 'day_within' };
const startValue = (op: string): string => (op === 'day_within' ? '7' : op === 'month' ? '1' : '');
export const startFor = (f: FieldView): FieldFilter => ({ fieldId: f.id, op: FIRST_OP[f.kind], value: startValue(FIRST_OP[f.kind]) });
const DATE_OPS = new Set(['on', 'before', 'after']);
export const changeOp = (f: FieldFilter, op: string): FieldFilter =>
  ({ ...f, op, value: DATE_OPS.has(op) && DATE_OPS.has(f.op) ? f.value : op === 'day_within' || op === 'month' || !needsValue(op) || DATE_OPS.has(op) || f.op === 'day_within' || f.op === 'month' ? startValue(op) : f.value });

/** Whether the server would accept it: the same limits, so "incomplete" is said before anything is sent. */
export function isComplete(f: FieldFilter): boolean {
  const v = f.value.trim();
  if (!f.fieldId) return false;
  if (!needsValue(f.op)) return true;
  if (f.op === 'day_within') return /^\d{1,3}$/.test(v) && Number(v) >= 1 && Number(v) <= 366;
  if (f.op === 'month') return /^\d{1,2}$/.test(v) && Number(v) >= 1 && Number(v) <= 12;
  // A native date box shows month or day first by the BROWSER's language, so dates are typed, day first, as everywhere here.
  if (DATE_OPS.has(f.op)) return /^\d{1,2}[./-]\d{1,2}[./-]\d{4}$|^\d{4}-\d{2}-\d{2}$/.test(v);
  return v !== '';
}

export function describeFilter(f: FieldFilter, fields: readonly FieldView[]): string {
  const name = fields.find((x) => x.id === f.fieldId)?.name ?? t.missingField;
  return t.describeField(name, f.op, DATE_OPS.has(f.op) ? formatIsoDay(f.value) : f.value);
}

export function FieldConditionEditor({ value, fields, onChange, placeholder = t.rules.chooseField, invalid }: {
  value: FieldFilter | null; fields: readonly FieldView[]; onChange: (next: FieldFilter | null) => void; placeholder?: string; invalid?: boolean;
}) {
  const field = value ? fields.find((f) => f.id === value.fieldId) : undefined;
  return (
    <>
      <SelectField label={t.rules.fieldLabel} placeholder={placeholder} value={value?.fieldId ?? ''}
        onChange={(id) => { const f = fields.find((x) => x.id === id); onChange(f ? startFor(f) : null); }}
        options={fields.map((f) => ({ value: f.id, label: f.name }))} />
      {value && field ? (
        <>
          <SelectField label={t.ops.label} placeholder={null} value={value.op} onChange={(op) => onChange(changeOp(value, op))}
            options={Object.entries(t.ops[field.kind]).map(([v, label]) => ({ value: v, label }))} />
          {value.op === 'month' ? (
            <SelectField label={t.ops.month} placeholder={null} value={value.value} onChange={(v) => onChange({ ...value, value: v })}
              options={t.ops.months.map((label, i) => ({ value: String(i + 1), label }))} />
          ) : needsValue(value.op) ? (
            <TextField
              label={value.op === 'day_within' ? t.ops.days : t.ops.value} value={DATE_OPS.has(value.op) ? formatIsoDay(value.value) : value.value} maxLength={200}
              aria-invalid={invalid || undefined}
              {...(DATE_OPS.has(value.op) ? { placeholder: t.profile.datePlaceholder, dir: 'ltr', inputMode: 'decimal' as const } : value.op === 'day_within' ? { inputMode: 'numeric' as const, dir: 'ltr' } : field.kind === 'number' ? { inputMode: 'decimal' as const, dir: 'ltr' } : {})}
              onChange={(e) => onChange({ ...value, value: e.currentTarget.value })}
            />
          ) : null}
        </>
      ) : null}
    </>
  );
}
