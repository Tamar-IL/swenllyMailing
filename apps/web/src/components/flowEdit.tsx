/**
 * apps/web/src/components/flowEdit.tsx — adding and changing a step, and the reasons to stop. One dialog for both adding and
 * changing, all of it ordinary form fields, so the whole flow can be built from the keyboard.
 */
import { useAccess } from '../lib/access.ts';
import { useEffect, useId, useRef, useState, type ReactNode } from 'react';
import { Link } from 'react-router-dom';
import { Button, TextArea, TextField } from './primitives.tsx';
import { DelayInput, MAX_DELAY_MINUTES, SelectField, delayLabel, lasting, typing, useDelayInput, usableGroups } from './automation.tsx';
import { EditDialog, saveAutomation, type FlowDialogProps } from './editDialog.tsx';
import { StepIcon, bareName, pathWord, question } from './flowView.tsx';
import { UserText } from '../lib/bidi.tsx';
import { useRuleRefs } from './ruleBuilder.tsx';
import { growth as hg } from '../i18n/index.ts';
import { flows as hf } from '../i18n/index.ts';
import type { AutomationStep, FlowStepKind } from '../lib/api.ts';
import { MAIN, canStand, nextAt, onLine, takesCheck, timeAt, waitBefore, type Line, type Slot } from '../lib/flow.ts';
import type { FieldList } from '../lib/people.ts';
import { shownField } from '../lib/peopleValues.ts';
import { useQuery } from '../lib/hooks.tsx';

/** Which line a step goes on: `null` = the main one. */
export type Place = { parentId: string; path: 'yes' | 'no' } | null;
type Draft = {
  kind: FlowStepKind; subject: string; body: string; groupId: string; from: string; field: string; value: string; note: string;
  check: 'file' | 'group' | 'message'; ref: string; place: string;
};
type Option = { value: string; label: string };
const KINDS: FlowStepKind[] = ['message', 'check', 'add_to_group', 'move_to_group', 'remove_from_group', 'set_field', 'clear_field', 'notify_owner'];
const placeKey = (p: Place): string => (p === null ? '' : `${p.parentId}:${p.path}`);
const lineAt = (key: string): Line => { const [parentId, path] = key.split(':'); return parentId ? { parentId, path: path as 'yes' | 'no' } : MAIN; };
const blank = (place: Place): Draft => ({ kind: 'message', subject: '', body: '', groupId: '', from: '', field: '', value: '', note: '', check: 'file', ref: '', place: placeKey(place) });
const fromStep = (s: AutomationStep): Draft => ({
  ...blank(s.parentId && s.path ? { parentId: s.parentId, path: s.path } : null), kind: s.kind, groupId: s.groupId ?? '', from: s.fromGroupId ?? '', note: s.note ?? '',
  field: s.fieldId ?? '', value: shownField(s.fieldKind ?? 'text', s.fieldValue ?? '') ?? '',
  check: s.condition?.kind ?? 'file', ref: s.condition?.fileId ?? s.condition?.groupId ?? s.condition?.messageId ?? '',
});
/** What is already chosen stays in the list even when it is no longer offered, so the field never looks empty. */
const keep = (list: Option[], id: string | null | undefined, label: string | null | undefined): Option[] =>
  (id && !list.some((o) => o.value === id) ? [{ value: id, label: label ?? hg.auto.triggerGone }, ...list] : list);

/**
 * `step` = change it; otherwise add a new one at `place`. On the map (`slot` for a new step, `side` for an old one) the place is
 * already known, so what is asked is how long to wait there, and whatever comes after moves along.
 */
export function StepDialog({ a, open, step, place, slot = null, side = false, more, onClose, onSaved }: FlowDialogProps & {
  open: boolean; step: AutomationStep | null; place: Place; slot?: Slot | null; side?: boolean; more?: ReactNode;
}) {
  const [d, setD] = useState<Draft>(() => blank(place));
  const delay = useDelayInput(0);
  const name = useId();
  const { people } = useAccess();
  const onGroup = d.kind === 'add_to_group' || d.kind === 'remove_from_group' || d.kind === 'move_to_group';
  const onField = d.kind === 'set_field' || d.kind === 'clear_field';
  const refs = useRuleRefs(open && (d.kind === 'check' || onGroup));
  const fieldList = useQuery<FieldList>(open && onField ? '/api/subscriber-fields' : null);
  const fields = fieldList.data?.fields ?? [];
  const checks = a.steps.filter((s) => s.kind === 'check');
  /** The time people are at when they come to this place. */
  const base = !side ? 0 : step ? step.delayMinutes - waitBefore(a.steps, step) : slot ? timeAt(a.steps, slot) : 0;
  const slotKey = slot ? `${slot.parentId}:${slot.path}:${slot.afterId}` : '';
  useEffect(() => {
    if (!open) return;
    setD(step ? fromStep(step) : blank(place));
    // In a path: at the time of its condition. At the end of a line: three days after its last step.
    const line = onLine(a.steps, place ?? MAIN), last = Math.max(0, ...(place === null ? a.steps : line).map((s) => s.delayMinutes));
    if (side) delay.reset(step ? waitBefore(a.steps, step) : slot && slot.afterId !== null && nextAt(a.steps, slot) === undefined ? 3 * 1440 : 0);
    else delay.reset(step ? step.delayMinutes : line.length > 0 ? last + 3 * 1440 : a.steps.find((s) => s.id === place?.parentId)?.delayMinutes ?? 0);
    /* eslint-disable-next-line react-hooks/exhaustive-deps */
  }, [open, step?.id, placeKey(place), slotKey]);
  const set = (p: Partial<Draft>) => setD((x) => ({ ...x, ...p }));
  /** Words the owner typed and has not saved. A choice from a list is made again in a second, and is not asked about. */
  const was = step ? fromStep(step) : blank(place);
  const typed = (['subject', 'body', 'note', 'value'] as const).some((k) => d[k].trim() !== was[k].trim());

  const submit = async (): Promise<string | void> => {
    if (!step && d.kind === 'message') {
      if (d.subject.trim() === '') return hg.auto.needSubject;
      if (d.body.trim() === '') return hg.auto.needBody;
    }
    if (onGroup && (d.groupId === '' || (d.kind === 'move_to_group' && d.from === ''))) return hf.step.chooseGroup;
    if (d.kind === 'move_to_group' && d.groupId === d.from) return hf.step.sameGroup;
    if (onField && d.field === '') return hf.step.chooseField;
    if (d.kind === 'set_field' && d.value.trim() === '') return hf.step.needValue;
    if (d.kind === 'check' && d.check !== 'file' && d.ref === '') return hf.errors['automation_condition_invalid']!;
    if (delay.minutes === null || base + delay.minutes > MAX_DELAY_MINUTES) return hg.auto.delayBad;
    const at = lineAt(d.place);
    const target = d.kind === 'message' ? {}
      : d.kind === 'notify_owner' ? { note: d.note.trim() }
        : d.kind === 'check' ? { condition: { kind: d.check, ...(d.check === 'group' ? { groupId: d.ref } : d.check === 'message' ? { messageId: d.ref } : { fileId: d.ref || null }) } }
          : onField ? { fieldId: d.field, ...(d.kind === 'set_field' ? { value: d.value.trim() } : {}) }
            : { groupId: d.groupId, ...(d.kind === 'move_to_group' ? { fromGroupId: d.from } : {}) };
    const where = at.parentId === null ? { parentId: null } : at;
    const next = side && slot && !step ? nextAt(a.steps, slot) : undefined;
    onSaved(step
      ? await saveAutomation(`/api/automations/${a.id}/steps/${step.id}`, side ? { delayMinutes: base + delay.minutes, shift: 'following', ...target } : { delayMinutes: delay.minutes, ...where, ...target })
      : await saveAutomation(`/api/automations/${a.id}/steps`, { kind: d.kind, delayMinutes: base + delay.minutes, ...where, ...(next ? { beforeId: next.id } : {}), ...target, ...(d.kind === 'message' ? { subject: d.subject, bodyText: d.body } : {}) }, 'POST'));
  };

  const groups = usableGroups(refs.groups).filter((g) => !g.rule).map((g) => ({ value: g.id, label: g.name }));
  const plain = keep(groups, step?.groupId, step?.groupName);
  const c = step?.condition;
  const options = d.check === 'group' ? keep(usableGroups(refs.groups).map((g) => ({ value: g.id, label: g.name })), c?.groupId, c?.groupName)
    : d.check === 'file' ? keep(refs.files.map((f) => ({ value: f.id, label: f.name })), c?.fileId, c?.fileName)
      : keep([...a.steps.filter((s) => s.kind === 'message').map((s) => ({ value: s.id, label: hf.check.ofThisFlow(s.number ?? 0, bareName(s.subject)) })),
        ...refs.broadcasts.map((b) => ({ value: b.id, label: bareName(b.subject) }))], c?.messageId, c?.messageSubject && bareName(c.messageSubject));
  const places = checks.flatMap((s) => (['yes', 'no'] as const).flatMap((p) => {
    const at: Line = { parentId: s.id, path: p };
    if (step ? !canStand(a.steps, step, at) : d.kind === 'check' && !takesCheck(a.steps, at)) return [];
    const outer = a.steps.find((x) => x.id === s.parentId);
    return [{ value: placeKey({ parentId: s.id, path: p }), label: `${outer ? `${hf.step.placeIn(pathWord(s.path!), question(outer.condition!))} · ` : ''}${hf.step.placeAt(pathWord(p), question(s.condition!), delayLabel(s.delayMinutes))}` }];
  }));

  return (
    <EditDialog open={open} width={640} side={side} more={more} unsaved={open && typed} title={step ? hf.step.editTitle : hf.step.dialogTitle} submitLabel={step ? hg.auto.save : hg.auto.add} onClose={onClose} onSubmit={submit}>
      {step ? null : (
        <fieldset className="choice-set choice-set--two">
          <legend>{hf.step.kindLegend}</legend>
          {KINDS.filter((k) => k !== 'check' || takesCheck(a.steps, lineAt(d.place))).map((k) => (
            <label key={k} className={`choice${d.kind === k ? ' is-chosen' : ''}`}>
              <input type="radio" name={name} checked={d.kind === k} onChange={() => set({ kind: k, ref: '', groupId: '', from: '', field: '', value: '' })} />
              <span><span className="choice__name"><StepIcon kind={k} /> {hf.step.kinds[k]}</span><span className="choice__help">{hf.step.kindHelp[k]}</span></span>
            </label>
          ))}
        </fieldset>
      )}
      {side && step?.kind === 'message' ? <p className="flow-card__title"><StepIcon kind="message" /> <strong><UserText value={bareName(step.subject)} /></strong></p> : null}
      {!step && d.kind === 'message' ? (
        <>
          <TextField label={hg.auto.stepSubject} value={d.subject} onChange={(e) => set({ subject: e.currentTarget.value })} />
          <TextArea label={hg.auto.stepBody} help={hg.auto.stepBodyHelp} rows={6} value={d.body} onChange={(e) => set({ body: e.currentTarget.value })} />
        </>
      ) : null}
      {d.kind === 'check' ? (
        <>
          <SelectField label={hf.check.legend} placeholder={null} value={d.check} onChange={(v) => set({ check: v as Draft['check'], ref: '' })}
            options={(['file', 'group', 'message'] as const).map((k) => ({ value: k, label: hf.check.kinds[k]! }))} />
          <SelectField label={d.check === 'file' ? hf.check.fileLabel : d.check === 'group' ? hf.step.groupLabel : hf.check.messageLabel} value={d.ref} onChange={(v) => set({ ref: v })}
            placeholder={d.check === 'file' ? hf.check.anyFile : hg.auto.choose} options={options} />
          <p className="footnote">{hf.check.asked}</p>
        </>
      ) : null}
      {onGroup ? (
        <>
          {d.kind === 'move_to_group' ? <SelectField label={hf.step.fromLabel} value={d.from} onChange={(v) => set({ from: v })} options={keep(groups, step?.fromGroupId, step?.fromGroupName)} /> : null}
          <SelectField label={d.kind === 'move_to_group' ? hf.step.toLabel : hf.step.groupLabel} value={d.groupId} onChange={(v) => set({ groupId: v })} options={plain} />
          <p className="footnote">{hf.step.onlyPlain} {refs.loaded && plain.length === 0 && people ? <Link to="/subscribers/groups">{hg.auto.goGroups}</Link> : null}</p>
        </>
      ) : null}
      {onField ? (
        <>
          <SelectField label={hf.step.fieldLabel} value={d.field} onChange={(v) => set({ field: v, value: '' })}
            options={keep(fields.map((f) => ({ value: f.id, label: f.name })), step?.fieldId, step?.fieldName)} />
          {fieldList.data && fields.length === 0 ? <p className="footnote">{hf.trigger.noAnyFields} {people ? <Link to="/subscribers/fields">{hf.trigger.goFields}</Link> : null}</p> : null}
          {d.kind === 'set_field' ? (
            <TextField label={hf.step.valueLabel} value={d.value} maxLength={200} {...typing(fields.find((f) => f.id === d.field)?.kind ?? (d.field === step?.fieldId ? step?.fieldKind ?? undefined : undefined))}
              onChange={(e) => set({ value: e.currentTarget.value })} />
          ) : null}
        </>
      ) : null}
      {d.kind === 'notify_owner' ? <TextField label={hf.step.noteLabel} help={hf.step.noteHelp} maxLength={200} value={d.note} onChange={(e) => set({ note: e.currentTarget.value })} /> : null}
      {side ? <DelayInput state={delay} label={hf.map.waitLabel} says={(m) => hf.map.total(lasting(base + m))} /> : <DelayInput state={delay} />}
      {side && step ? <p className="footnote">{hf.map.waitHelp}</p> : null}
      {!side && places.length > 0 ? (
        <SelectField label={hf.step.placeLabel} placeholder={null} value={d.place} onChange={(v) => set({ place: v })} options={[{ value: '', label: hf.step.placeMain }, ...places]} />
      ) : null}
    </EditDialog>
  );
}

/** "How long do we wait here": one number, asked where it is drawn. */
export function WaitDialog({ a, step, onClose, onSaved }: FlowDialogProps & { step: AutomationStep | null }) {
  const delay = useDelayInput(0);
  const wait = step ? waitBefore(a.steps, step) : 0, base = step ? step.delayMinutes - wait : 0;
  useEffect(() => { if (step) delay.reset(wait); /* eslint-disable-next-line react-hooks/exhaustive-deps */ }, [step?.id]);
  return (
    <EditDialog open={step !== null} side title={hf.map.waitTitle} submitLabel={hg.auto.save} onClose={onClose}
      onSubmit={async () => {
        if (delay.minutes === null || base + delay.minutes > MAX_DELAY_MINUTES) return hg.auto.delayBad;
        onSaved(await saveAutomation(`/api/automations/${a.id}/steps/${step!.id}`, { delayMinutes: base + delay.minutes, shift: 'following' }));
      }}>
      <DelayInput state={delay} label={hf.map.waitLabel} says={(m) => hf.map.total(lasting(base + m))} />
      <p className="footnote">{hf.map.waitHelp}</p>
    </EditDialog>
  );
}

type Row = { key: number; kind: 'file' | 'group'; ref: string };
let nextRow = 1;
export const MAX_EXITS = 5;
export function ExitsDialog({ a, open, onClose, onSaved }: FlowDialogProps & { open: boolean }) {
  const [rows, setRows] = useState<Row[]>([]);
  const refs = useRuleRefs(open);
  const list = useRef<HTMLOListElement>(null);
  const grew = useRef(false);
  useEffect(() => { if (open) setRows(a.exits.map((x) => ({ key: nextRow++, kind: x.kind, ref: x.fileId ?? x.groupId ?? '' }))); /* eslint-disable-next-line react-hooks/exhaustive-deps */ }, [open]);
  useEffect(() => { if (grew.current) { grew.current = false; list.current?.querySelector<HTMLElement>('li:last-child select')?.focus(); } }, [rows.length]);
  const set = (key: number, p: Partial<Row>) => setRows((all) => all.map((r) => (r.key === key ? { ...r, ...p } : r)));
  const was = (r: Row) => a.exits.find((x) => r.ref !== '' && (x.fileId ?? x.groupId) === r.ref);
  const optionsOf = (r: Row): Option[] => (r.kind === 'file'
    ? keep(refs.files.map((f) => ({ value: f.id, label: f.name })), was(r)?.fileId, was(r)?.fileName)
    : keep(usableGroups(refs.groups).filter((g) => a.trigger.kind !== 'joined_group' || g.id !== a.trigger.groupId).map((g) => ({ value: g.id, label: g.name })), was(r)?.groupId, was(r)?.groupName));
  return (
    <EditDialog open={open} width={640} title={hf.exits.title} submitLabel={hg.auto.save} onClose={onClose}
      onSubmit={async () => {
        if (rows.some((r) => r.kind === 'group' && r.ref === '')) return hf.exits.incomplete;
        onSaved(await saveAutomation(`/api/automations/${a.id}`, { exits: rows.map((r) => (r.kind === 'file' ? { kind: 'file', fileId: r.ref || null } : { kind: 'group', groupId: r.ref })) }));
      }}>
      <p className="footnote">{hf.exits.dialogHelp}</p>
      {rows.length === 0 ? <p>{hf.exits.none}</p> : (
        <ol className="exit-rows" ref={list}>
          {rows.map((r, i) => (
            <li key={r.key}>
              <fieldset className="exit-row">
                <legend>{hf.exits.row(i + 1)}</legend>
                <SelectField label={hf.exits.kindLabel} placeholder={null} value={r.kind} onChange={(v) => set(r.key, { kind: v as Row['kind'], ref: '' })}
                  options={(['file', 'group'] as const).map((k) => ({ value: k, label: hf.exits.kinds[k]! }))} />
                <SelectField label={r.kind === 'file' ? hf.check.fileLabel : hf.step.groupLabel} value={r.ref} onChange={(v) => set(r.key, { ref: v })}
                  placeholder={r.kind === 'file' ? hf.check.anyFile : hg.auto.choose} options={optionsOf(r)} />
                <Button variant="quiet" size="sm" type="button" aria-label={hf.exits.removeRow(i + 1)} onClick={() => setRows((all) => all.filter((x) => x.key !== r.key))}>{hf.step.remove}</Button>
              </fieldset>
            </li>
          ))}
        </ol>
      )}
      {rows.length < MAX_EXITS ? <div><Button variant="secondary" size="sm" type="button" onClick={() => { grew.current = true; setRows((all) => [...all, { key: nextRow++, kind: 'file', ref: '' }]); }}>{hf.exits.add}</Button></div> : null}
    </EditDialog>
  );
}

const EVERY = [1, 2, 3, 6, 12];
/** Once each, or again when they come back. A group by date gets no "12 months": the week can open a day earlier next year. */
export function RepeatDialog({ a, open, onClose, onSaved }: FlowDialogProps & { open: boolean }) {
  const max = a.trigger.maxRepeatMonths;   // the server refuses more, so more is never offered
  const first = String(Math.min(max, a.repeatMonths ?? (a.trigger.byDate ? 6 : 3)));
  const [again, setAgain] = useState(a.repeatMonths !== null);
  const [months, setMonths] = useState(first);
  const name = useId();
  useEffect(() => { if (open) { setAgain(a.repeatMonths !== null); setMonths(first); } /* eslint-disable-next-line react-hooks/exhaustive-deps */ }, [open]);
  const offered = [...new Set([...EVERY.filter((m) => m <= max), Number(first)])].sort((x, y) => x - y);
  return (
    <EditDialog open={open} title={hf.repeat.title} submitLabel={hg.auto.save} onClose={onClose}
      onSubmit={async () => { onSaved(await saveAutomation(`/api/automations/${a.id}`, { repeatMonths: again ? Number(months) : null })); }}>
      <fieldset className="choice-set">
        <legend>{hf.repeat.legend}</legend>
        {[false, true].map((v) => (
          <label key={String(v)} className={`choice${again === v ? ' is-chosen' : ''}`}>
            <input type="radio" name={name} checked={again === v} onChange={() => setAgain(v)} />
            <span><span className="choice__name">{v ? hf.repeat.again : hf.repeat.once}</span><span className="choice__help">{v ? hf.repeat.againHelp(a.trigger.kind) : hf.repeat.onceHelp}</span></span>
          </label>
        ))}
      </fieldset>
      {again ? (
        <>
          <SelectField label={hf.repeat.monthsLabel} placeholder={null} value={months} onChange={setMonths} options={offered.map((m) => ({ value: String(m), label: hf.repeat.every(m) }))} />
          <p className="footnote">{a.trigger.byDate ? (max >= 6 ? hf.repeat.dateNote : hf.repeat.dateMax(max)) : hf.repeat.countedFrom}</p>
        </>
      ) : null}
    </EditDialog>
  );
}
