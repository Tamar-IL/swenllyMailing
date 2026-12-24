/**
 * apps/web/src/components/SignInAgain.tsx — the session ended while somebody was writing. They sign in here, over the page,
 * and nothing on it is lost. Only as the same person: the words behind the dialog are theirs, so the address is fixed.
 */
import { useId, useState, type FormEvent } from 'react';
import { Button, Field, Modal } from './primitives.tsx';
import { api, ApiError } from '../lib/api.ts';
import { useAuth, useMe } from '../lib/hooks.tsx';
import { main as he } from '../i18n/index.ts';
import { writing as hw } from '../i18n/index.ts';

export function SignInAgain({ open, onClose, onDone }: { open: boolean; onClose: () => void; onDone: () => void }) {
  const { refresh } = useAuth();
  const email = useMe().user.email;
  const formId = useId();
  const [password, setPassword] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    if (busy) return;
    setBusy(true); setError(null);
    try {
      await api('/api/auth/login', { method: 'POST', body: { email, password } });
      await refresh();   // the new session has a new CSRF token
      setPassword('');
      onDone();
    } catch (err) {
      setError(err instanceof ApiError && err.isOffline ? he.login.networkError : err instanceof ApiError && err.status === 429 ? he.login.tooMany : he.login.invalid);
    } finally { setBusy(false); }
  };

  return (
    <Modal open={open} title={hw.signIn.title} onClose={onClose}
      footer={<><Button variant="secondary" onClick={onClose}>{hw.signIn.later}</Button><Button type="submit" form={formId} variant="primary" loading={busy}>{hw.signIn.submit}</Button></>}>
      <form id={formId} onSubmit={(e) => void submit(e)} noValidate>
        <p>{hw.signIn.body}</p>
        <p>{hw.signIn.as(email)}</p>
        <Field label={he.login.password} error={error}>
          {({ id, describedBy, invalid }) => (
            <input id={id} className="input input--ltr" type="password" dir="ltr" value={password} autoComplete="current-password" required
              onChange={(e) => setPassword(e.currentTarget.value)} aria-describedby={describedBy} aria-invalid={invalid || undefined} />
          )}
        </Field>
        <input type="hidden" name="username" autoComplete="username" value={email} readOnly />
      </form>
    </Modal>
  );
}
