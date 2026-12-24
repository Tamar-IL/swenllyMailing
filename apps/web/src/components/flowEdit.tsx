/**
 * apps/web/src/components/flowEdit.tsx — adding and changing a step, and the reasons to stop. One dialog for both adding and
 * changing, all of it ordinary form fields, so the whole flow can be built from the keyboard.
 */
import { useAccess } from '../lib/access.ts';
import { useEffect, useId, useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import { Button, TextArea, TextField } from './primitives.tsx';
import { DelayInput, SelectField, delayLabel, useDelayInput, usableGroups } from './automation.tsx';
import { EditDialog, saveAutomation, type FlowDialogProps } from './editDialog.tsx';
import { StepIcon, bareName, pathWord, question } from './flowView.tsx';
import { useRuleRefs } from './ruleBuilder.tsx';
import { growth as hg } from '../i18n/index.ts';
import { flows as hf } from '../i18n/index.ts';
import type { AutomationStep, FlowStepKind } from '../lib/api.ts';

export type Place = { parentId: string; path: 'yes' | 'no' } | null;
type Draft = { kind: FlowStepKind; subject: string; body: string; groupId: string; note: string; check: 'file' | 'group' | 'message'; ref: string; place: string };
type Option = { value: string; label: string };
const KINDS: FlowStepKind[] = ['message', 'check', 'add_to_group', 'remove_from_group', 'notify_owner'];
const placeKey = (p: Place): string => (p === null ? '' : `${p.parentId}:${p.path}`);
const blank = (place: Place): Draft => ({ kind: 'message', subject: '', body: '', groupId: '', note: '', check: 'file', ref: '', place: placeKey(place) });
const fromStep = (s: AutomationStep): Draft => ({
  ...blank(s.parentId && s.path ? { parentId: s.parentId, path: s.path } : null), kind: s.kind, groupId: s.groupId ?? '', note: s.note ?? '',
  check: s.condition?.kind ?? 'file', ref: s.condition?.fileId ?? s.condition?.groupId ?? s.condition?.messageId ?? '',
});
/** What is already chosen stays in the list even when it is no longer offered, so the field never looks empty. */
const keep = (list: Option[], id: string | null | undefined, label: string | null | undefined): Option[] =>
  (id && !list.some((o) => o.value === id) ? [{ value: id, label: label ?? hg.auto.triggerGone }, ...list] : list);

/** `step` = change it; otherwise add a new one at `place`. */
export function StepDialog({ a, open, step, place, onClose, onSaved }: FlowDialogProps & { open: boolean; step: AutomationStep | null; place: Place }) {
  const [d, setD] = useState<Draft>(() => blank(place));
  const delay = useDelayInput(0);
  const name = useId();
  const onGroup = d.kind === 'add_to_group' || d.kind === 'remove_from_group';
  const { people } = useAccess();
  const refs = useRuleRefs(open && (d.kind === 'check' || onGroup));
  const checks = a.steps.filter((s) => s.kind === 'check');
  useEffect(() => {
    if (!open) return;
    setD(step ? fromStep(step) : blank(place));
    // In a path: at the time of its condition. On the main line: three days after the last step.
    const inPath = place === null ? [] : a.steps.filter((s) => s.parentId === place.parentId && s.path === place.path);
    const near = place === null || inPath.length > 0 ? (place === null ? a.steps : inPath) : [];
    const last = Math.max(0, ...near.map((s) => s.delayMinutes));
    delay.reset(step ? step.delayMinutes : near.length > 0 ? last + 3 * 1440 : a.steps.find((s) => s.id === place?.parentId)?.delayMinutes ?? 0);
    /* eslint-disable-next-line react-hooks/exhaustive-deps */
  }, [open, step?.id, placeKey(place)]);
  const set = (p: Partial<Draft>) => setD((x) => ({ ...x, ...p }));

  const submit = async (): Promise<string | void> => {
    if (!step && d.kind === 'message') {
      if (d.subject.trim() === '') return hg.auto.needSubject;
      if (d.body.trim() === '') return hg.auto.needBody;
    }
    if (onGroup && d.groupId === '') return hf.step.chooseGroup;
    if (d.kind === 'check' && d.check !== 'file' && d.ref === '') return hf.errors['automation_condition_invalid']!;
    if (delay.minutes === null) return hg.auto.delayBad;
    const [parentId, path] = d.place === '' ? [null, null] : d.place.split(':');
    const target = d.kind === 'message' ? {}
      : d.kind === 'notify_owner' ? { note: d.note.trim() }
        : d.kind === 'check' ? { condition: { kind: d.check, ...(d.check === 'group' ? { groupId: d.ref } : d.check === 'message' ? { messageId: d.ref } : { fileId: d.ref || null }) } }
          : { groupId: d.groupId };
    const where = { delayMinutes: delay.minutes, ...(parentId === null ? { parentId } : { parentId, path }) };
    onSaved(step
      ? await saveAutomation(`/api/automations/${a.id}/steps/${step.id}`, { ...where, ...target })
      : await saveAutomation(`/api/automations/${a.id}/steps`, { kind: d.kind, ...where, ...target, ...(d.kind === 'message' ? { subject: d.subject, bodyText: d.body } : {}) }, 'POST'));
  };

  const plain = keep(usableGroups(refs.groups).filter((g) => !g.rule).map((g) => ({ value: g.id, label: g.name })), step?.groupId, step?.groupName);
  const c = step?.condition;
  const options = d.check === 'group' ? keep(usableGroups(refs.groups).map((g) => ({ value: g.id, label: g.name })), c?.groupId, c?.groupName)
    : d.check === 'file' ? keep(refs.files.map((f) => ({ value: f.id, label: f.name })), c?.fileId, c?.fileName)
      : keep([...a.steps.filter((s) => s.kind === 'message').map((s) => ({ value: s.id, label: hf.check.ofThisFlow(s.number ?? 0, bareName(s.subject)) })),
        ...refs.broadcasts.map((b) => ({ value: b.id, label: b.subject }))], c?.messageId, c?.messageSubject);

  return (
    <EditDialog open={open} width={640} title={step ? hf.step.editTitle : hf.step.dialogTitle} submitLabel={step ? hg.auto.save : hg.auto.add} onClose={onClose} onSubmit={submit}>
      {step ? null : (
        <fieldset className="choice-set choice-set--two">
          <legend>{hf.step.kindLegend}</legend>
          {KINDS.filter((k) => k !== 'check' || d.place === '').map((k) => (
            <label key={k} className={`choice${d.kind === k ? ' is-chosen' : ''}`}>
              <input type="radio" name={name} checked={d.kind === k} onChange={() => set({ kind: k, ref: '', groupId: '' })} />
              <span><span className="choice__name"><StepIcon kind={k} /> {hf.step.kinds[k]}</span><span className="choice__help">{hf.step.kindHelp[k]}</span></span>
            </label>
          ))}
        </fieldset>
      )}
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
          <SelectField label={hf.step.groupLabel} value={d.groupId} onChange={(v) => set({ groupId: v })} options={plain} />
          <p className="footnote">{hf.step.onlyPlain} {refs.loaded && plain.length === 0 && people ? <Link to="/subscribers/groups">{hg.auto.goGroups}</Link> : null}</p>
        </>
      ) : null}
      {d.kind === 'notify_owner' ? <TextField label={hf.step.noteLabel} help={hf.step.noteHelp} maxLength={200} value={d.note} onChange={(e) => set({ note: e.currentTarget.value })} /> : null}
      <DelayInput state={delay} />
      {d.kind !== 'check' && checks.length > 0 ? (
        <SelectField label={hf.step.placeLabel} placeholder={null} value={d.place} onChange={(v) => set({ place: v })}
          options={[{ value: '', label: hf.step.placeMain }, ...checks.flatMap((s) => (['yes', 'no'] as const).map((p) => ({ value: `${s.id}:${p}`, label: hf.step.placeAt(pathWord(p), question(s.condition!), delayLabel(s.delayMinutes)) })))]} />
      ) : null}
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
    : keep(usableGroups(refs.groups).filter((g) => g.id !== a.trigger.groupId).map((g) => ({ value: g.id, label: g.name })), was(r)?.groupId, was(r)?.groupName));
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
