/**
 * apps/web/src/components/campaigns/ComposerGuide.tsx — the top of the composer: the private name, and the same three steps
 * the drafts list shows, each a jump to its place on the page.
 *
 * The name is saved on its own (`PATCH /api/campaigns/:id`): it is not content, so it never touches the review, and it can be
 * changed while the draft is locked. A new message has no draft yet, so its name waits for the first save.
 */
import { useEffect, useRef, useState } from 'react';
import { TextField } from '../primitives.tsx';
import { CampaignSteps, goToStep, STEP_KEYS, type StepKey, type StepsView } from './Steps.tsx';
import { campaignError } from './dialogs.tsx';
import { campaigns as hc } from '../../i18n/index.ts';
import { api } from '../../lib/api.ts';

export function ComposerGuide({ draftId, storedName, steps, goTo }: {
  draftId: string | null;
  /** The name the opened draft has; `null` until it is known (or for a new message). */
  storedName: string | null;
  steps: StepsView;
  /** `?step=` of the address: where the owner asked to land, once the draft is on the screen. */
  goTo: string | null;
}) {
  const [name, setName] = useState('');
  const [note, setNote] = useState<{ error?: string; saved?: true }>({});
  const saved = useRef('');
  useEffect(() => { if (storedName !== null) { saved.current = storedName; setName(storedName); } }, [storedName]);

  const save = async (id: string, value: string) => {
    const before = saved.current;
    saved.current = value;
    try {
      const r = await api<{ internalName: string | null }>(`/api/campaigns/${id}`, { method: 'PATCH', body: { name: value } });
      if (saved.current === value) { saved.current = r.internalName ?? ''; setName((v) => (v === value ? r.internalName ?? '' : v)); setNote({ saved: true }); }
    } catch (err) { if (saved.current === value) saved.current = before; setNote({ error: campaignError(err) }); }
  };
  const now = useRef({ draftId, name }); now.current = { draftId, name };
  // The words were kept as a new draft (the old one was deleted): that one has no name yet.
  const named = useRef<string | null>(null);
  useEffect(() => {
    if (draftId !== null) { if (named.current !== null && named.current !== draftId) saved.current = ''; named.current = draftId; }
    if (draftId === null || name === saved.current) return;
    setNote({});
    const timer = setTimeout(() => void save(draftId, name), 900);
    return () => clearTimeout(timer);
  }, [draftId, name]);
  // Leaving inside the pause: the name goes out on the way.
  useEffect(() => () => { const v = now.current; if (v.draftId !== null && v.name !== saved.current) void save(v.draftId, v.name); }, []);

  const landed = useRef(false);
  useEffect(() => {
    if (landed.current || draftId === null || !(STEP_KEYS as readonly string[]).includes(goTo ?? '')) return;
    landed.current = true;
    const timer = setTimeout(() => goToStep(goTo as StepKey), 0);
    return () => clearTimeout(timer);
  }, [draftId, goTo]);

  return (
    <div className="composer-guide">
      <CampaignSteps steps={steps} />
      <div className="composer-guide__name">
        <TextField label={hc.naming.label} placeholder={hc.naming.placeholder} maxLength={100} value={name} error={note.error ?? null}
          help={<span role="status">{note.saved ? hc.naming.saved : draftId === null && name.trim() !== '' ? hc.naming.waiting : hc.naming.help}</span>}
          onChange={(e) => setName(e.currentTarget.value)} />
      </div>
    </div>
  );
}
