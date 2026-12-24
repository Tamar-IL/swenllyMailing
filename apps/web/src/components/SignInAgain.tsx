/**
 * apps/web/src/components/SignInAgain.tsx — the session ended while somebody was writing. They sign in here, over the page,
 * and nothing on it is lost. Only as the same person in the same business: the words behind the dialog are theirs, so the
 * address is fixed. Someone who signed in again in another tab is not asked for anything: coming back here is enough.
 */
import { useEffect, useId, useRef, useState, type FormEvent } from 'react';
import { Button, Field, Modal } from './primitives.tsx';
import { api, ApiError } from '../lib/api.ts';
import { useAuth, useMe } from '../lib/hooks.tsx';
import { main as he } from '../i18n/index.ts';
import { writing as hw } from '../i18n/index.ts';

export function SignInAgain({ open, other = false, onClose, onDone }: {
  open: boolean;
  /** Another account was signed into in this browser. */
  other?: boolean;
  onClose: () => void; onDone: () => void;
}) {
  const { renew, returnHere } = useAuth();
  const email = useMe().user.email;
  const formId = useId();
  const [password, setPassword] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const done = useRef(onDone);
  done.current = onDone;
  useEffect(() => {
    if (!open) return undefined;
    const back = () => { void renew().then(({ now }) => { if (now === 'same') done.current(); }); };
    window.addEventListener('focus', back);
    return () => window.removeEventListener('focus', back);
  }, [open, renew]);

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    if (busy) return;
    setBusy(true); setError(null);
    try {
      // Another tab may have signed in already. If it is somebody else there, the server wants that session's token.
      const before = await renew();
      if (before.now === 'offline') { setError(he.login.networkError); return; }
      if (before.now !== 'same' && !(before.now === 'otherBusiness' && await returnHere())) {
        await api('/api/auth/login', { method: 'POST', body: { email, password }, csrf: before.csrf ?? 'bootstrap' });
        // Signing in lands in the business used last, which another tab may have changed: this page goes back to its own.
        if (!(await returnHere())) { setError((await renew()).now === 'offline' ? he.login.networkError : hw.signIn.notHere); return; }
      }
      setPassword('');
      onDone();
    } catch (err) {
      setError(err instanceof ApiError && err.isOffline ? he.login.networkError : err instanceof ApiError && err.status === 429 ? he.login.tooMany : he.login.invalid);
    } finally { setBusy(false); }
  };

  return (
    <Modal open={open} title={other ? hw.signIn.titleOther : hw.signIn.title} onClose={onClose}
      footer={<><Button variant="secondary" onClick={onClose}>{hw.signIn.later}</Button><Button type="submit" form={formId} variant="primary" loading={busy}>{hw.signIn.submit}</Button></>}>
      <form id={formId} onSubmit={(e) => void submit(e)} noValidate>
        <p>{other ? hw.signIn.bodyOther : hw.signIn.body}</p>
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
