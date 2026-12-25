/**
 * apps/web/src/components/shell/InvitePane.tsx — joining a team from the login screen. Two steps: the address and the code, then a
 * name and a new password, or the password of the account the person already has. The server says which only to a correct code.
 */
import { useState, type FormEvent } from 'react';
import { Button, EmailField, Field, TextField } from '../primitives.tsx';
import { account as ac } from '../../i18n/index.ts';
import { main as he } from '../../i18n/index.ts';
import { api, ApiError, type InviteSeen } from '../../lib/api.ts';
import { useAuth } from '../../lib/hooks.tsx';
import { roleName, roleSentence } from '../refused.tsx';
import { InviteCodeField } from './InviteCodeField.tsx';
import { joinError } from './JoinDialog.tsx';

const t = ac.invite;

export function InvitePane({ onBack }: { onBack: () => void }) {
  const { refresh } = useAuth();
  const [email, setEmail] = useState('');
  const [code, setCode] = useState('');
  const [name, setName] = useState('');
  const [password, setPassword] = useState('');
  const [seen, setSeen] = useState<InviteSeen | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const submit = async (event: FormEvent) => {
    event.preventDefault(); setBusy(true); setError(null);
    try {
      if (!seen) setSeen(await api<InviteSeen>('/api/auth/invite/check', { method: 'POST', body: { email, code } }));
      else { await api('/api/auth/invite/accept', { method: 'POST', body: { email, code, password, displayName: name } }); await refresh(); }
    } catch (err) { setError(err instanceof ApiError && err.isOffline ? he.login.networkError : joinError(err)); } finally { setBusy(false); }
  };

  return (
    <form onSubmit={(e) => void submit(e)} noValidate>
      <h1 className="login__title">{seen ? t.into(seen.businessName) : t.title}</h1>
      <p className="login__lede">{seen ? t.as(roleName(seen.role)) : t.intro}</p>
      {seen ? <p className="field__help">{roleSentence(seen.role, seen.areas)}</p> : null}
      {!seen ? (
        <>
          <EmailField label={he.login.email} value={email} autoComplete="username" required onChange={(e) => setEmail(e.currentTarget.value)} />
          <InviteCodeField value={code} onChange={setCode} error={error} />
        </>
      ) : (
        <>
          {seen.hasAccount ? <p>{t.existing}</p> : <TextField label={t.name} value={name} autoComplete="name" maxLength={120} required onChange={(e) => setName(e.currentTarget.value)} />}
          <Field label={seen.hasAccount ? t.password : t.newPassword} help={seen.hasAccount ? undefined : t.newPasswordHelp} error={error}>
            {({ id, describedBy, invalid }) => (
              <input id={id} className="input input--ltr" type="password" dir="ltr" value={password} autoComplete={seen.hasAccount ? 'current-password' : 'new-password'} required
                aria-describedby={describedBy} aria-invalid={invalid || undefined} onChange={(e) => setPassword(e.currentTarget.value)} />
            )}
          </Field>
        </>
      )}
      <div className="login__actions">
        <Button type="submit" variant="primary" size="lg" loading={busy}>{seen ? t.join : t.next}</Button>
        <button type="button" className="btn btn--text btn--sm" onClick={onBack}>{he.login.backToLogin}</button>
      </div>
    </form>
  );
}
