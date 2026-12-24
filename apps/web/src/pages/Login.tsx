/**
 * apps/web/src/pages/Login.tsx — UX §1.3, and deliberately not a magic link.
 *
 *   > the owner is plausibly *also* behind a filter, and `swenlly.com` is not whitelisted. A
 *   > magic *link* is exactly the artefact this market cannot click. A 6-digit code travels in
 *   > the plain-text body and is typed into whatever browser the owner can reach.
 *
 * So the reset flow is three panes in one screen — ask, type the code, set a password — and it
 * says so in words on the first pane: `אין קישור ללחוץ עליו`. Somebody who is used to magic
 * links needs to be told that nothing is going to arrive with a button in it.
 *
 * Two error-handling rules from §5.2, which are the only places this screen has judgment in it:
 * a wrong credential and an unknown address get the SAME sentence (the server already answers
 * identically, and inventing a friendlier message for one of them would undo that), and a
 * network failure is distinguished from a refusal — telling an offline owner that their password
 * is wrong is both false and alarming.
 */
import { useState, type FormEvent } from 'react';
import { api, ApiError } from '../lib/api.ts';
import { useAuth } from '../lib/hooks.tsx';
import { Button, CodeField, EmailField, Field, TextField } from '../components/primitives.tsx';
import { LanguageSwitch } from '../components/LanguageSwitch.tsx';
import { InvitePane } from '../components/shell/InvitePane.tsx';
import { account } from '../i18n/index.ts';
const invite = account.invite;
import { main as he } from '../i18n/index.ts';

type Pane = 'signIn' | 'requestCode' | 'enterCode' | 'invite' | 'done';

const MIN_PASSWORD_LENGTH = 10;

export function LoginScreen() {
  const { refresh } = useAuth();
  const [pane, setPane] = useState<Pane>('signIn');
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [code, setCode] = useState('');
  const [newPassword, setNewPassword] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const fail = (err: unknown): void => {
    if (err instanceof ApiError && err.isOffline) { setError(he.login.networkError); return; }
    if (err instanceof ApiError && err.status === 429) { setError(he.login.tooMany); return; }
    if (err instanceof ApiError && err.code === 'weak_password') { setError(he.login.resetWeak); return; }
    if (err instanceof ApiError && err.code === 'invalid_code') { setError(he.login.resetBadCode); return; }
    // Everything else on this screen is one sentence, on purpose.
    setError(he.login.invalid);
  };

  const submitSignIn = async (event: FormEvent) => {
    event.preventDefault();
    setError(null); setBusy(true);
    try {
      await api('/api/auth/login', { method: 'POST', body: { email, password } });
      // `refresh()` re-reads identity and the CSRF token together; the shell renders on success.
      await refresh();
    } catch (err) { fail(err); } finally { setBusy(false); }
  };

  const submitRequestCode = async (event: FormEvent) => {
    event.preventDefault();
    setError(null); setBusy(true);
    try {
      await api('/api/auth/reset/request', { method: 'POST', body: { email } });
      // The same message whether or not the address exists — the server answers identically and
      // the screen must not be the thing that leaks it.
      setNotice(he.login.resetSent);
      setPane('enterCode');
    } catch (err) { fail(err); } finally { setBusy(false); }
  };

  const submitCode = async (event: FormEvent) => {
    event.preventDefault();
    setError(null); setBusy(true);
    try {
      await api('/api/auth/reset/confirm', { method: 'POST', body: { email, code, newPassword } });
      setNotice(he.login.resetDone);
      setPassword(''); setCode(''); setNewPassword('');
      setPane('signIn');
    } catch (err) { fail(err); } finally { setBusy(false); }
  };

  return (
    <div className="login">
      <div className="login__card">
        <div className="login__brand">{he.shell.brand}</div>
        <LanguageSwitch signedIn={false} className="lang-switch lang-switch--login" />

        {pane === 'signIn' ? (
          <form onSubmit={submitSignIn} noValidate>
            <h1 className="login__title">{he.login.title}</h1>
            {notice ? <p className="login__notice" role="status">{notice}</p> : null}
            <EmailField
              label={he.login.email} value={email} autoComplete="username" required
              onChange={(e) => setEmail(e.currentTarget.value)}
            />
            <Field label={he.login.password} error={error}>
              {({ id, describedBy, invalid }) => (
                <input
                  id={id} className="input input--ltr" type="password" dir="ltr"
                  value={password} autoComplete="current-password" required
                  onChange={(e) => setPassword(e.currentTarget.value)}
                  aria-describedby={describedBy} aria-invalid={invalid || undefined}
                />
              )}
            </Field>
            <div className="login__actions">
              <Button type="submit" variant="primary" size="lg" loading={busy}>{he.login.submit}</Button>
              <button
                type="button" className="btn btn--text btn--sm"
                onClick={() => { setPane('requestCode'); setError(null); setNotice(null); }}
              >
                {he.login.forgot}
              </button>
              <button type="button" className="btn btn--text btn--sm" onClick={() => { setPane('invite'); setError(null); setNotice(null); }}>{invite.open}</button>
            </div>
          </form>
        ) : null}

        {pane === 'invite' ? <InvitePane onBack={() => setPane('signIn')} /> : null}

        {pane === 'requestCode' ? (
          <form onSubmit={submitRequestCode} noValidate>
            <h1 className="login__title">{he.login.resetTitle}</h1>
            {/* Said out loud: nothing is going to arrive with a button in it. */}
            <p className="login__lede">{he.login.resetIntro}</p>
            <EmailField
              label={he.login.email} value={email} autoComplete="username" required
              error={error}
              onChange={(e) => setEmail(e.currentTarget.value)}
            />
            <div className="login__actions">
              <Button type="submit" variant="primary" size="lg" loading={busy}>{he.login.resetSend}</Button>
              <button type="button" className="btn btn--text btn--sm"
                onClick={() => { setPane('signIn'); setError(null); }}>
                {he.login.backToLogin}
              </button>
            </div>
          </form>
        ) : null}

        {pane === 'enterCode' ? (
          <form onSubmit={submitCode} noValidate>
            <h1 className="login__title">{he.login.resetTitle}</h1>
            {notice ? <p className="login__notice" role="status">{notice}</p> : null}
            <CodeField
              label={he.login.resetCode} value={code} required
              onChange={(e) => setCode(e.currentTarget.value)}
            />
            <Field
              label={he.login.resetNewPassword}
              help={he.interpolate(he.login.resetPasswordHelp, { n: MIN_PASSWORD_LENGTH }).join('')}
              error={error}
            >
              {({ id, describedBy, invalid }) => (
                <input
                  id={id} className="input input--ltr" type="password" dir="ltr"
                  value={newPassword} autoComplete="new-password" required minLength={MIN_PASSWORD_LENGTH}
                  onChange={(e) => setNewPassword(e.currentTarget.value)}
                  aria-describedby={describedBy} aria-invalid={invalid || undefined}
                />
              )}
            </Field>
            <div className="login__actions">
              <Button type="submit" variant="primary" size="lg" loading={busy}>
                {he.login.resetSubmit}
              </Button>
              <button type="button" className="btn btn--text btn--sm"
                onClick={() => { setPane('signIn'); setError(null); setNotice(null); }}>
                {he.login.backToLogin}
              </button>
            </div>
          </form>
        ) : null}
      </div>
    </div>
  );
}
