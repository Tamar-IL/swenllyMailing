/**
 * apps/web/src/pages/settings/useSettingsForm.tsx — one section's fields: what is stored, what was typed, and saving only what
 * changed. Two things a section cannot forget because they live here: leaving with unsaved words asks first, and a change to the
 * sender details that touches messages the owner already approved asks what to do with them (the server refuses until it is told).
 */
import { useCallback, useEffect, useRef, useState, type ReactNode } from 'react';
import { useNavigate } from 'react-router-dom';
import { Button, Modal } from '../../components/primitives.tsx';
import { account as ac } from '../../i18n/index.ts';
import { main as he } from '../../i18n/index.ts';
import { api, ApiError, type ApprovedMessage, type SettingsView } from '../../lib/api.ts';
import { formatDateTime } from '../../lib/format.ts';
import { useAuth, useToast } from '../../lib/hooks.tsx';

export type Fields = SettingsView['settings'] & { displayName: string };
export type SectionProps = { view: SettingsView; onSaved: (v: SettingsView) => void };
const stored = (v: SettingsView): Fields => ({ ...v.settings, displayName: v.tenant.displayName });

/** `field: at most 40 characters` from the server, as the sentence for that field. */
function fieldErrors(lines: unknown): Partial<Record<string, string>> {
  const out: Record<string, string> = {};
  for (const line of Array.isArray(lines) ? lines.map(String) : []) {
    const [field, why = ''] = line.split(/:\s*/, 2);
    out[field!] = why.includes('link') ? ac.save.noLink : why.includes('at most') ? ac.save.tooLong : why.includes('approved messages') ? ac.business.missingLine : why.includes('empty') ? ac.save.required : he.errors.saveFailed;
  }
  return out;
}

export function useSettingsForm({ view, onSaved }: SectionProps) {
  const toast = useToast();
  const { refresh } = useAuth();
  const base = stored(view);
  const [typed, setTyped] = useState<Partial<Fields>>({});
  const [errors, setErrors] = useState<Partial<Record<string, string>>>({});
  const [failed, setFailed] = useState(false);
  const [busy, setBusy] = useState(false);
  const [affected, setAffected] = useState<ApprovedMessage[] | null>(null);
  const v: Fields = { ...base, ...typed };
  const changes = Object.fromEntries(Object.entries(typed).filter(([k, x]) => x !== base[k as keyof Fields])) as Partial<Fields>;
  const dirty = Object.keys(changes).length > 0;

  const set = <K extends keyof Fields>(key: K, value: Fields[K]) => { setTyped((t) => ({ ...t, [key]: value })); setErrors((e) => ({ ...e, [key]: undefined })); };
  const discard = () => { setTyped({}); setErrors({}); setFailed(false); };
  const save = async (approvedMessages?: 'keep' | 'update') => {
    setBusy(true); setErrors({}); setFailed(false);
    try {
      const next = await api<SettingsView>('/api/settings', { method: 'PATCH', body: { ...changes, ...(approvedMessages ? { approvedMessages } : {}) } });
      setAffected(null); setTyped({}); onSaved(next); toast(ac.save.saved);
      if ('displayName' in changes || 'timezone' in changes) void refresh();   // the header shows the name, and every time is on the clock
    } catch (err) {
      if (err instanceof ApiError && err.code === 'approved_messages_affected') { setAffected(err.detail['messages'] as ApprovedMessage[]); return; }
      setAffected(null);
      const byField = err instanceof ApiError ? fieldErrors(err.detail['errors']) : {};
      setErrors(byField); setFailed(Object.keys(byField).length === 0);
    } finally { setBusy(false); }
  };

  const footer = (
    <>
      <SaveBar dirty={dirty} busy={busy} failed={failed} onSave={() => void save()} onDiscard={discard} />
      {affected ? <ApprovedDialog messages={affected} busy={busy} onClose={() => setAffected(null)} onChoose={(how) => void save(how)} /> : null}
    </>
  );
  return { v, set, error: (field: keyof Fields): string | null => errors[field] ?? null, footer };
}

export function SaveBar({ dirty, busy, failed, onSave, onDiscard }: { dirty: boolean; busy: boolean; failed: boolean; onSave: () => void; onDiscard: () => void }) {
  return (
    <>
      {dirty ? (
        <div className="save-bar" role="group" aria-label={ac.save.unsaved}>
          <p className="save-bar__text" role="status">{failed ? he.errors.saveFailed : ac.save.unsaved}</p>
          <Button variant="secondary" onClick={onDiscard}>{ac.save.discard}</Button>
          <Button variant="primary" loading={busy} onClick={onSave}>{ac.save.save}</Button>
        </div>
      ) : null}
      <LeaveGuard on={dirty} />
    </>
  );
}

/** Asks before a link inside the app throws the typed words away; the browser asks for a closed tab. */
export function LeaveGuard({ on }: { on: boolean }) {
  const navigate = useNavigate();
  const [to, setTo] = useState<string | null>(null);
  const leaving = useRef(false);
  useEffect(() => {
    if (!on) return;
    leaving.current = false;
    const click = (e: MouseEvent) => {
      if (leaving.current || e.button !== 0 || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return;
      const a = (e.target as Element | null)?.closest?.('a[href]');
      const href = a?.getAttribute('href') ?? '';
      if (!a || !href.startsWith('/') || a.getAttribute('target') === '_blank') return;
      e.preventDefault(); e.stopPropagation(); setTo(href);
    };
    const unload = (e: BeforeUnloadEvent) => { e.preventDefault(); };
    document.addEventListener('click', click, true); window.addEventListener('beforeunload', unload);
    return () => { document.removeEventListener('click', click, true); window.removeEventListener('beforeunload', unload); };
  }, [on]);
  const stay = useCallback(() => setTo(null), []);
  return (
    <Modal
      open={to !== null} title={ac.save.leaveTitle} onClose={stay}
      footer={<><Button variant="secondary" onClick={stay}>{ac.save.stay}</Button><Button variant="primary" onClick={() => { leaving.current = true; const go = to!; setTo(null); navigate(go); }}>{ac.save.leave}</Button></>}
    >
      <p>{ac.save.leaveBody}</p>
    </Modal>
  );
}

const SHOWN = 5;
function ApprovedDialog({ messages, busy, onClose, onChoose }: { messages: ApprovedMessage[]; busy: boolean; onClose: () => void; onChoose: (how: 'keep' | 'update') => void }) {
  const [how, setHow] = useState<'keep' | 'update'>('keep');
  const option = (value: 'keep' | 'update', label: string, help: string): ReactNode => (
    <label className="choice"><input type="radio" name="approved" checked={how === value} onChange={() => setHow(value)} /><span><strong>{label}</strong><span className="field__help">{help}</span></span></label>
  );
  return (
    <Modal
      open title={ac.approved.title} onClose={onClose}
      footer={<><Button variant="secondary" onClick={onClose}>{ac.approved.cancel}</Button><Button variant="primary" loading={busy} onClick={() => onChoose(how)}>{ac.approved.confirm}</Button></>}
    >
      <p>{ac.approved.body(messages.length)}</p>
      <ul className="approved-list">
        {messages.slice(0, SHOWN).map((m) => (
          <li key={m.id}><bdi dir="auto">{m.subject}</bdi><span className="footnote">{m.kind === 'automation' ? ac.approved.automation : m.scheduledAt ? formatDateTime(m.scheduledAt) : null}</span></li>
        ))}
        {messages.length > SHOWN ? <li className="footnote">{ac.approved.more(messages.length - SHOWN)}</li> : null}
      </ul>
      <fieldset className="choices"><legend className="visually-hidden">{ac.approved.title}</legend>
        {option('keep', ac.approved.keep, ac.approved.keepHelp)}{option('update', ac.approved.update, ac.approved.updateHelp)}
      </fieldset>
    </Modal>
  );
}
