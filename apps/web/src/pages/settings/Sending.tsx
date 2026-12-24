/** Where the replies go (behind a code mailed to the new address), and the label of commercial messages. */
import { useState, type ReactNode } from 'react';
import { Button, Checkbox, CodeField, EmailField } from '../../components/primitives.tsx';
import { Section } from '../../components/status.tsx';
import { Machine } from '../../lib/bidi.tsx';
import { account as ac } from '../../i18n/index.ts';
import { main as he } from '../../i18n/index.ts';
import { api, ApiError } from '../../lib/api.ts';
import { useAuth, useToast } from '../../lib/hooks.tsx';
import { useSettingsForm, type SectionProps } from './useSettingsForm.tsx';

function ReplyTo({ view, onChanged }: { view: SectionProps['view']; onChanged: () => void }) {
  const toast = useToast();
  const { refresh } = useAuth();
  const [replyTo, setReplyTo] = useState('');
  const [code, setCode] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const run = async (work: () => Promise<unknown>, done: () => void, refused: string) => {
    setBusy(true); setError(null);
    try { await work(); done(); onChanged(); } catch (err) { setError(err instanceof ApiError && err.status === 400 ? refused : he.errors.saveFailed); } finally { setBusy(false); }
  };
  const request = () => run(() => api('/api/settings/reply-to/request', { method: 'POST', body: { email: replyTo } }), () => setError(null), ac.teamErrors['invalid_address']!);
  const confirm = () => run(() => api('/api/settings/reply-to/confirm', { method: 'POST', body: { code } }), () => { setCode(''); setReplyTo(''); toast(he.settings.replyToChanged); void refresh(); }, he.settings.replyToBadCode);
  return (
    <>
      <p className="field__label">{he.settings.replyTo}</p>
      <Machine value={view.tenant.ownerEmail} />
      <p className="field__help">{he.settings.replyToHelp}</p>
      {view.pendingReplyTo ? (
        <form className="setting-pending" onSubmit={(e) => { e.preventDefault(); void confirm(); }}>
          <p>{he.interpolate(he.settings.replyToCodeSent, { email: <Machine key="e" value={view.pendingReplyTo.proposed} /> }).map((part, i) => <span key={i}>{part as ReactNode}</span>)}</p>
          <CodeField label={he.settings.replyToCodeLabel} value={code} error={error} onChange={(e) => setCode(e.currentTarget.value)} />
          <Button type="submit" variant="primary" size="sm" loading={busy}>{he.settings.replyToConfirm}</Button>
        </form>
      ) : (
        <form className="setting-pending" onSubmit={(e) => { e.preventDefault(); void request(); }}>
          <EmailField label={he.settings.replyToChange} value={replyTo} error={error} onChange={(e) => setReplyTo(e.currentTarget.value)} />
          <Button type="submit" variant="secondary" size="sm" loading={busy}>{he.settings.replyToChange}</Button>
        </form>
      )}
    </>
  );
}

export function SendingSection(props: SectionProps & { reload: () => void }) {
  const { v, set, footer } = useSettingsForm(props);
  return (
    <>
      <Section title={ac.sending.replies}><ReplyTo view={props.view} onChanged={props.reload} /></Section>
      <Section title={ac.sending.label}>
        <Checkbox label={ac.sending.labelToggle} checked={v.commercialLabel} onChange={(x) => set('commercialLabel', x)} />
        <p className="field__help">{he.settings.commercialLabelNote}</p>
      </Section>
      {footer}
    </>
  );
}
