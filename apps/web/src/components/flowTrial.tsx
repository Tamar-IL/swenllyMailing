/**
 * apps/web/src/components/flowTrial.tsx — "what would happen to this person?". The server walks the flow and answers with
 * dates; nothing is sent and nothing is written. The owner picks someone from the list, or nobody in particular.
 */
import { useEffect, useId, useState } from 'react';
import { Button, ErrorState, Loading, Modal, TextField } from './primitives.tsx';
import { Machine } from '../lib/bidi.tsx';
import { SelectField } from './automation.tsx';
import { StepIcon, question, stepTitle } from './flowView.tsx';
import { main as he } from '../i18n/index.ts';
import { growth as hg } from '../i18n/index.ts';
import { flows as hf } from '../i18n/index.ts';
import type { AutomationView, SubscriberPage, SubscriberRow, Trial } from '../lib/api.ts';
import { formatWall, wallToIso, wallClock } from '../lib/design.ts';
import { useQuery } from '../lib/hooks.tsx';
import { useAccess } from '../lib/access.ts';

const SHOWN = 8;
export const SEARCH_DEBOUNCE_MS = 300;

function PersonPicker({ chosen, onChoose }: { chosen: SubscriberRow | null; onChoose: (s: SubscriberRow | null) => void }) {
  const [text, setText] = useState('');
  const [term, setTerm] = useState('');
  useEffect(() => { const t = setTimeout(() => setTerm(text.trim().length >= 2 ? text.trim() : ''), SEARCH_DEBOUNCE_MS); return () => clearTimeout(t); }, [text]);
  const found = useQuery<SubscriberPage>(term && !chosen ? `/api/subscribers?q=${encodeURIComponent(term)}&limit=${SHOWN}` : null);
  if (chosen) return <p className="trial-person"><span>{hf.trial.chosen(chosen.email)}</span> <Button variant="quiet" size="sm" onClick={() => onChoose(null)}>{hf.exits.change}</Button></p>;
  const rows = (found.data?.rows ?? []).slice(0, SHOWN);
  return (
    <div className="trial-find">
      <TextField label={hf.trial.find} help={hf.trial.findHelp} value={text} onChange={(e) => setText(e.currentTarget.value)} />
      <div aria-live="polite">
        {term && found.data && rows.length === 0 ? <p className="footnote">{hf.trial.noneFound}</p> : null}
        {term && found.error ? <p role="alert">{he.errors.loadFailed}</p> : null}
        {term && rows.length > 0 ? (
          <ul className="trial-found">{rows.map((r) => <li key={r.id}><Button variant="quiet" size="sm" onClick={() => onChoose(r)}><Machine value={r.email} /></Button></li>)}</ul>
        ) : null}
        {term && found.data && rows.length > 0 && found.data.total > rows.length ? <p className="footnote">{hf.trial.more(found.data.total - rows.length)}</p> : null}
      </div>
    </div>
  );
}

export function TrialDialog({ a, open, onClose }: { a: AutomationView; open: boolean; onClose: () => void }) {
  const name = useId();
  const { people } = useAccess();   // a real person is chosen by address
  const [real, setReal] = useState(false);
  const [person, setPerson] = useState<SubscriberRow | null>(null);
  const [set, setSet] = useState<Record<string, 'yes' | 'no' | ''>>({});
  const [when, setWhen] = useState({ date: '', time: '' });
  useEffect(() => {
    if (!open) return;
    const at = a.trigger.at !== null && Date.parse(a.trigger.at) > Date.now() ? Date.parse(a.trigger.at) : Date.now();
    setReal(false); setPerson(null); setSet({}); setWhen(wallClock(at));
  }, [open, a.trigger.at]);
  const startAt = wallToIso(when.date, when.time);
  const query = new URLSearchParams();
  if (real && person) query.set('subscriberId', person.id);
  if (startAt) query.set('startAt', startAt);
  for (const k of ['yes', 'no'] as const) { const ids = Object.keys(set).filter((id) => set[id] === k); if (ids.length > 0) query.set(k, ids.join(',')); }
  const ready = open && startAt !== null && (!real || person !== null);
  const q = useQuery<{ trial: Trial }>(ready ? `/api/automations/${a.id}/trial?${query.toString()}` : null);
  const checks = a.steps.filter((s) => s.kind === 'check');
  const t = ready ? q.data?.trial ?? null : null;

  return (
    <Modal open={open} title={hf.trial.title} onClose={onClose} width={640} footer={<Button variant="secondary" onClick={onClose}>{hg.auto.close}</Button>}>
      <p>{hf.trial.intro}</p>
      {people ? <fieldset className="choice-set choice-set--two">
        <legend>{hf.trial.whoLegend}</legend>
        {[false, true].map((r) => (
          <label key={String(r)} className={`choice${real === r ? ' is-chosen' : ''}`}>
            <input type="radio" name={name} checked={real === r} onChange={() => setReal(r)} /><span>{r ? hf.trial.real : hf.trial.madeUp}</span>
          </label>
        ))}
      </fieldset> : null}
      {real ? <PersonPicker chosen={person} onChoose={setPerson} /> : null}
      <fieldset className="trial-box">
        <legend>{hf.trial.startLabel}</legend>
        <div className="schedule__when">
          <label className="field"><span className="field__label">{hf.trigger.dateLabel}</span><input type="date" className="input" value={when.date} onChange={(e) => setWhen({ ...when, date: e.currentTarget.value })} /></label>
          <label className="field"><span className="field__label">{hf.trigger.timeLabel}</span><input type="time" className="input" value={when.time} onChange={(e) => setWhen({ ...when, time: e.currentTarget.value })} /></label>
        </div>
      </fieldset>
      {checks.length > 0 ? (
        <fieldset className="trial-box">
          <legend>{hf.trial.answersLegend}</legend>
          {checks.map((s) => (
            <SelectField key={s.id} label={question(s.condition!)} placeholder={null} value={set[s.id] ?? ''} onChange={(v) => setSet({ ...set, [s.id]: v as 'yes' | 'no' | '' })}
              options={[{ value: '', label: hf.trial.asIs }, { value: 'yes', label: hf.trial.answerYes }, { value: 'no', label: hf.trial.answerNo }]} />
          ))}
        </fieldset>
      ) : null}
      {ready ? (
        <section className="trial-result" aria-labelledby={`${name}-r`} aria-live="polite" aria-busy={q.loading}>
          <h4 id={`${name}-r`} className="dialog-sub">{hf.trial.resultTitle}</h4>
          {q.loading && !t ? <Loading label={he.shell.loading} /> : null}
          {q.error ? <ErrorState title={hf.trial.failed} onRetry={q.refetch} retryLabel={he.errors.retry} /> : null}
          {t ? (
            <>
              <p className="footnote">{hf.trial.starts(formatWall(t.startsAt))}</p>
              {t.entries.length === 0 && t.stoppedBy === null ? <p>{hf.trial.nothing}</p> : null}
              <ol className="trial-list">
                {t.entries.map((e) => {
                  const s = a.steps.find((x) => x.id === e.stepId);
                  return (
                    <li key={e.stepId} className={`trial-entry trial-entry--${e.result}`}>
                      <StepIcon kind={e.kind} />
                      <div>
                        <p className="trial-entry__when">{formatWall(e.at)}</p>
                        <p className="trial-entry__what">{s ? stepTitle(s) : ''}</p>
                        <p className="trial-entry__result">{e.result === 'happens' ? hf.trial.result.happens[e.kind] : hf.trial.result[e.result]}{e.chosen ? ` ${hf.trial.assumed}` : ''}</p>
                        {e.goesAt !== e.at ? <p className="trial-entry__rest">{hf.trial.rests(formatWall(e.goesAt))}</p> : null}
                      </div>
                    </li>
                  );
                })}
              </ol>
              <p><strong>{t.stoppedBy === null ? hf.trial.ends : hf.trial.stopped[t.stoppedBy]}</strong></p>
            </>
          ) : null}
        </section>
      ) : null}
    </Modal>
  );
}
