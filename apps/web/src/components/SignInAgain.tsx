/**
 * apps/web/src/components/SignInAgain.tsx — the session ended while a page was open. They sign in here, over the page,
 * and nothing on it is lost. Only as the same person in the same business: what is behind the dialog is theirs, so the
 * address is fixed. Someone who signed in again in another tab is not asked for anything: coming back here is enough.
 *
 * Somebody who was removed from the business cannot come back to it. They are told so, may copy what they wrote, and go on
 * to another business of theirs or to the sign-in screen.
 */
import { useEffect, useId, useRef, useState, useSyncExternalStore, type FormEvent } from 'react';
import { Button, Field, Modal } from './primitives.tsx';
import { api, ApiError } from '../lib/api.ts';
import { openBusiness } from '../lib/business.ts';
import { useAuth, useMe } from '../lib/hooks.tsx';
import { main as he } from '../i18n/index.ts';
import { writing as hw } from '../i18n/index.ts';

export function SignInAgain({ open, other = false, kept = false, onClose, onDone }: {
  open: boolean;
  /** Another account was signed into in this browser. */
  other?: boolean;
  /** What was written is also in this browser, and will be offered again. */
  kept?: boolean;
  onClose: () => void; onDone: () => void;
}) {
  const { renew, returnHere, toSignIn } = useAuth();
  const { user: { email }, tenant } = useMe();
  const formId = useId();
  const [password, setPassword] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  /** Signed in, and this business is not theirs any more. */
  const [removed, setRemoved] = useState(false);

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
        if (!(await returnHere())) {
          if ((await renew()).now === 'offline') { setError(he.login.networkError); return; }
          const mine = await api<{ businesses: { id: string }[] }>('/api/businesses', { anyBusiness: true }).catch(() => null);
          if (mine && !mine.businesses.some((b) => b.id === tenant.id)) setRemoved(true); else setError(he.errors.generic);
          return;
        }
      }
      setPassword('');
      onDone();
    } catch (err) {
      // The server gives one answer to a wrong password and to a person who is in no business, so both are said.
      setError(err instanceof ApiError && err.isOffline ? he.login.networkError : err instanceof ApiError && err.status === 429 ? he.login.tooMany : hw.signIn.refused(tenant.displayName));
    } finally { setBusy(false); }
  };

  if (removed) {
    return (
      <Modal open={open} title={hw.signIn.removedTitle(tenant.displayName)} onClose={onClose}
        footer={<><Button variant="secondary" onClick={onClose}>{hw.signIn.copyFirst}</Button><Button variant="primary" data-autofocus onClick={() => openBusiness()}>{hw.signIn.myBusiness}</Button></>}>
        <p>{hw.signIn.removedBody}</p><p>{hw.signIn.removedCopy}</p>
      </Modal>
    );
  }
  return (
    <Modal open={open} title={other ? hw.signIn.titleOther : hw.signIn.title} onClose={onClose}
      footer={<><Button variant="secondary" onClick={onClose}>{hw.signIn.later}</Button><Button type="submit" form={formId} variant="primary" loading={busy}>{hw.signIn.submit}</Button></>}>
      <form id={formId} onSubmit={(e) => void submit(e)} noValidate>
        <p>{other ? hw.signIn.bodyOther : hw.signIn.body}</p>
        <p>{hw.signIn.as(email)}</p>
        <Field label={he.login.password} error={error}>
          {({ id, describedBy, invalid }) => (
            <input id={id} className="input input--ltr" type="password" dir="ltr" value={password} autoComplete="current-password" required data-autofocus
              onChange={(e) => setPassword(e.currentTarget.value)} aria-describedby={describedBy} aria-invalid={invalid || undefined} />
          )}
        </Field>
        <input type="hidden" name="username" autoComplete="username" value={email} readOnly />
      </form>
      <p className="footnote">{kept ? hw.signIn.screenKept : hw.signIn.screenLost} <Button variant="text" size="sm" onClick={toSignIn}>{hw.signIn.screen}</Button></p>
    </Modal>
  );
}

// ---- a page that asks by itself ----------------------------------------------------------------------
let own: (() => void) | null = null;
const watchers = new Set<() => void>();
const setOwn = (fn: (() => void) | null) => { own = fn; for (const tell of [...watchers]) tell(); };
const watch = (tell: () => void) => { watchers.add(tell); return () => { watchers.delete(tell); }; };
/** The composer keeps its words in the browser and saves them when they are back, so it shows the question itself. */
export function useOwnSignIn(ended: () => void): void {
  const latest = useRef(ended);
  latest.current = ended;
  useEffect(() => { const fn = () => latest.current(); setOwn(fn); return () => { if (own === fn) setOwn(null); }; }, []);
}

/** Everywhere else: whatever was refused because the session ended, the question comes up over the page. */
export function SessionEnded() {
  const { sessionEnded } = useAuth();
  const theirs = useSyncExternalStore(watch, () => own, () => null);
  const [later, setLater] = useState(0);
  useEffect(() => { if (sessionEnded > 0) theirs?.(); }, [sessionEnded, theirs]);
  if (sessionEnded === 0 || theirs !== null) return null;
  return (
    <>
      <SignInAgain open={later !== sessionEnded} onClose={() => setLater(sessionEnded)} onDone={() => setLater(0)} />
      {later === sessionEnded
        ? <div className="offline-bar business-changed" role="status"><span>{hw.signIn.ended}</span><Button variant="secondary" size="sm" onClick={() => setLater(0)}>{hw.signIn.open}</Button></div>
        : null}
    </>
  );
}
