/**
 * apps/web/src/components/assistantSettings.tsx — Settings -> `העוזר` (doc 21 §4.6, decision M11).
 * Shown only when the assistant exists for this deployment (`/config.available`): the operator's kill
 * switch is silent, this one is the owner's and visible. Off needs no confirmation (it is reversible
 * and cautious); a running turn is cancelled first.
 */
import { useState } from 'react';
import { Button, Modal } from './primitives.tsx';
import { Section } from './status.tsx';
import { ApiError } from '../lib/api.ts';
import { deleteConversation, setOwnerEnabled } from '../lib/assistantApi.ts';
import { useAssistantOptional } from '../lib/assistant.tsx';
import { useToast } from '../lib/hooks.tsx';
import { a } from '../i18n/heAssistant.ts';

export function AssistantSettingsSection() {
  const as = useAssistantOptional();
  const toast = useToast();
  const [busy, setBusy] = useState(false);
  const [confirm, setConfirm] = useState(false);
  const [error, setError] = useState<string | null>(null);
  if (!as || as.configState !== 'ready' || !as.config?.available) return null;
  const on = as.config.ownerEnabled;
  const t = a.settings;

  const choose = async (enabled: boolean) => {
    if (enabled === on || busy) return;
    setBusy(true); setError(null);
    try {
      if (!enabled && as.turn) as.cancel();
      await setOwnerEnabled(enabled);
      await as.reloadConfig();
      toast(enabled ? t.toastOn : t.toastOff);
    } catch { setError(t.failed); } finally { setBusy(false); }
  };

  const clear = async () => {
    setBusy(true); setError(null);
    try {
      await deleteConversation();
      await as.reloadConversation();
      setConfirm(false);
      toast(t.cleared);
    } catch (e) {
      setConfirm(false);
      setError(e instanceof ApiError && e.status === 409 ? a.busy.noNew : a.newConversationConfirm.failed);
    } finally { setBusy(false); }
  };

  return (
    <Section title={t.title}>
      <fieldset className="assistant-settings">
        <legend className="visually-hidden">{t.group}</legend>
        <label className="assistant-settings__opt">
          <input type="radio" name="assistant-on" checked={on} disabled={busy} onChange={() => void choose(true)} />
          <span>{t.on}</span>
        </label>
        <label className="assistant-settings__opt">
          <input type="radio" name="assistant-on" checked={!on} disabled={busy} onChange={() => void choose(false)} />
          <span>{t.off}</span>
        </label>
      </fieldset>
      <p className="section__description">{t.whenOff}</p>
      <p className="section__description">{t.provider}</p>
      {error ? <p className="section__description" role="status">{error}</p> : null}
      <div><Button variant="secondary" onClick={() => setConfirm(true)}>{t.clear}</Button></div>
      <Modal
        open={confirm} title={t.clear} onClose={() => setConfirm(false)}
        footer={(
          <>
            <Button variant="secondary" onClick={() => setConfirm(false)}>{t.clearCancel}</Button>
            <Button variant="destructive" loading={busy} onClick={() => void clear()}>{t.clearDo}</Button>
          </>
        )}
      >
        <p>{t.clearConfirm}</p>
      </Modal>
    </Section>
  );
}
