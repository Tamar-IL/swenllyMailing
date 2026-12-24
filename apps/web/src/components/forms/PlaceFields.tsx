/** Where a form lives, and for one that opens by itself: when, for whom, how often and on which pages. */
import { useState, type ReactNode } from 'react';
import { Choice } from '../designer/BlockFields.tsx';
import { Field, TextArea, TextField } from '../primitives.tsx';
import { Part, Tick } from './parts.tsx';
import { appears, FORM_KINDS, LIMITS, type FormContent, type FormPlace } from '../../lib/forms.ts';
import { forms as t } from '../../i18n/index.ts';

const p = t.editor.place;
type Set = (next: Partial<FormPlace>) => void;

/** A whole number with limits. Keeps its own text, so a half-typed number is neither rewritten nor saved. */
function NumberField({ label, value, min, max, onChange }: { label: string; value: number; min: number; max: number; onChange: (n: number) => void }) {
  const [text, setText] = useState(String(value));
  const read = (s: string): number | null => { const n = /^\d{1,4}$/.test(s.trim()) ? Number(s) : NaN; return n >= min && n <= max ? n : null; };
  return (
    <TextField
      label={label} inputMode="numeric" dir="ltr" maxLength={4} value={text} error={read(text) === null ? p.number(min, max) : null}
      onChange={(e) => { const s = e.currentTarget.value, n = read(s); setText(s); if (n !== null) onChange(n); }}
    />
  );
}

/** Pieces of addresses, one on each line. What was typed stays as typed; the server keeps each as a browser will compare it. */
function Addresses({ label, help, value, onChange }: { label: string; help: string; value: string[]; onChange: (next: string[]) => void }) {
  const [text, setText] = useState(value.join('\n'));
  const linesOf = (s: string): string[] => s.split('\n').map((l) => l.trim()).filter((l) => l !== '');
  const wrong = (lines: string[]): string | null => (lines.length > LIMITS.addresses ? p.addressesMany(LIMITS.addresses) : lines.some((l) => l.length > LIMITS.address) ? p.addressLong(LIMITS.address) : lines.some((l) => l.includes('#')) ? p.addressHash : null);
  return (
    <TextArea
      label={label} help={help} rows={2} dir="ltr" value={text} error={wrong(linesOf(text))}
      onChange={(e) => { const s = e.currentTarget.value, lines = linesOf(s); setText(s); if (wrong(lines) === null) onChange(lines); }}
    />
  );
}

const Under = ({ title, children }: { title: string; children: ReactNode }) => <fieldset className="form-under"><legend>{title}</legend>{children}</fieldset>;

/** One way to open: a tick, and the number that belongs to it. */
function Opener({ label, value, first, min, max, number, onChange }: { label: string; value: number | null; first: number; min: number; max: number; number: string; onChange: (n: number | null) => void }) {
  return (
    <div className="form-opener">
      <Tick checked={value !== null} onChange={(on) => onChange(on ? first : null)}>{label}</Tick>
      {value === null ? null : <NumberField label={number} value={value} min={min} max={max} onChange={onChange} />}
    </div>
  );
}

type Props = { c: FormContent; change: (next: FormContent) => void };

export function PlaceFields({ c, change }: Props) {
  const at = c.place;
  const set: Set = (next) => change({ ...c, place: { ...at, ...next } });
  return (
    <Part title={p.legend}>
      <fieldset className="form-kinds">
        <legend className="visually-hidden">{p.kind}</legend>
        {FORM_KINDS.map((k) => (
          <label key={k} className={`form-kind${at.kind === k ? ' is-chosen' : ''}`}>
            <input type="radio" name="form-kind" checked={at.kind === k} onChange={() => set({ kind: k })} />
            <span className="form-kind__text"><strong>{t.kinds[k].name}</strong><span>{t.kinds[k].about}</span></span>
          </label>
        ))}
      </fieldset>
      {at.kind === 'page' ? null : <p className="footnote">{p.needsCode} {p.pageToo}</p>}
      {at.kind === 'corner' ? <Choice legend={p.side} value={at.side} options={[['right', p.sides.right], ['left', p.sides.left]]} onChange={(side) => set({ side })} /> : null}
      {at.kind === 'bar' ? <Choice legend={p.edge} value={at.edge} options={[['top', p.edges.top], ['bottom', p.edges.bottom]]} onChange={(edge) => set({ edge })} /> : null}
    </Part>
  );
}

/** Only for a form that opens by itself: when, for whom, how often, on which pages. */
export function RuleFields({ c, change, need }: Props & { need: (part: string, empty: boolean) => string | null }) {
  const at = c.place;
  const set: Set = (next) => change({ ...c, place: { ...at, ...next } });
  if (!appears(at.kind)) return null;
  return (
    <Part title={p.rules}>
      <Under title={p.when}>
        <Opener label={p.after} number={p.seconds} value={at.after} first={5} min={0} max={LIMITS.seconds} onChange={(after) => set({ after })} />
        <Opener label={p.scroll} number={p.percent} value={at.scroll} first={50} min={1} max={100} onChange={(scroll) => set({ scroll })} />
        <Tick checked={at.leave} onChange={(leave) => set({ leave })} help={p.leaveHelp}>{p.leave}</Tick>
        <p className="footnote" role="status">{at.after === null && at.scroll === null && !at.leave ? p.never : `${p.whenHelp} ${p.link}`}</p>
      </Under>
      <Choice legend={p.again} value={at.again} options={[['days', p.agains.days], ['visit', p.agains.visit], ['once', p.agains.once], ['always', p.agains.always]]} onChange={(again) => set({ again })} />
      {at.again === 'days' ? <NumberField label={p.days} value={at.days} min={1} max={LIMITS.days} onChange={(days) => set({ days })} /> : null}
      <p className="footnote">{p.againHelp}</p>
      <Under title={p.screens}>
        <div className="form-pair">
          <Tick checked={at.computer} onChange={(computer) => set({ computer })}>{p.computer}</Tick>
          <Tick checked={at.phone} onChange={(phone) => set({ phone })}>{p.phone}</Tick>
        </div>
        {need('screens', !at.computer && !at.phone) ? <p className="field__error" role="alert">{need('screens', true)}</p> : null}
      </Under>
      <Under title={p.addresses}>
        <Addresses label={p.only} help={p.addressesHelp} value={at.only} onChange={(only) => set({ only })} />
        <Addresses label={p.not} help={p.notHelp} value={at.not} onChange={(not) => set({ not })} />
      </Under>
      <Under title={p.dates}>
        <div className="form-pair">
          {(['from', 'until'] as const).map((k) => (
            <Field key={k} label={p[k]} error={k === 'until' ? need('dates', at.from !== null && at.until !== null && at.until < at.from) : null}>
              {({ id, describedBy, invalid }) => (
                <input id={id} type="date" className="input" value={at[k] ?? ''} min="2000-01-01" max="2099-12-31" aria-describedby={describedBy} aria-invalid={invalid || undefined} onChange={(e) => { const v = e.currentTarget.value; if (v === '' || /^20\d\d-/.test(v)) set({ [k]: v === '' ? null : v }); }} />
              )}
            </Field>
          ))}
        </div>
        <p className="footnote">{p.datesHelp}</p>
      </Under>
    </Part>
  );
}
