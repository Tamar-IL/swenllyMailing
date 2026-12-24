/**
 * apps/web/src/components/LeaveGuard.tsx — a question before unsaved words are left behind, wherever the way out is:
 * a link of the app, the Back button, signing out, or closing the page (there the browser asks in its own words).
 *
 * The app runs on `BrowserRouter`, which has no blocker of its own, so a link is caught before React sees the click, and
 * Back is caught before the router hears of it and the address is put back.
 */
import { useEffect, useRef, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { Button, Modal } from './primitives.tsx';
import { writing as hw } from '../i18n/index.ts';
import { holdBack, holdCopies, holdSignOut } from '../lib/unsaved.ts';

type Way = { kind: 'link'; to: string } | { kind: 'back' } | { kind: 'signOut'; answer: (said: 'go' | 'stay') => void };

export function LeaveGuard({ active, closing = active, kept, trySave }: {
  active: boolean;
  /** Closing the page stops a save that is still on its way, so there it is asked sooner than inside the app. */
  closing?: boolean;
  /** The words are also in this browser, and will be offered again. */
  kept: boolean;
  /** One more try before a sign-out. True when nothing is left unsaved. */
  trySave?: () => Promise<boolean>;
}) {
  const navigate = useNavigate();
  const [way, setWay] = useState<Way | null>(null);
  const live = useRef({ active, closing, trySave });
  live.current = { active, closing, trySave };
  const letGo = useRef(false);

  useEffect(() => {
    const here = () => ({ url: window.location.pathname + window.location.search + window.location.hash, state: window.history.state as unknown });
    let place = here();
    // The router rewrites the address of this page now and then (`?draft=`): the newest is the one to come back to.
    const remember = () => { place = here(); };
    const onClick = (e: MouseEvent) => {
      remember();
      if (!live.current.active || letGo.current || e.defaultPrevented || e.button !== 0 || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return;
      const a = (e.target as Element | null)?.closest?.('a[href]') as HTMLAnchorElement | null;
      if (!a || (a.target && a.target !== '_self') || a.hasAttribute('download')) return;
      const to = new URL(a.href, window.location.href);
      if (to.origin !== window.location.origin || (to.pathname === window.location.pathname && to.hash !== '')) return;
      e.preventDefault(); e.stopPropagation();
      setWay({ kind: 'link', to: to.pathname + to.search + to.hash });
    };
    const onPop = (e: PopStateEvent) => {
      if (!live.current.active || letGo.current || window.location.pathname === place.url.split(/[?#]/)[0]) { remember(); return; }
      e.stopImmediatePropagation();
      window.history.pushState(place.state, '', place.url);
      setWay({ kind: 'back' });
    };
    const onClose = (e: BeforeUnloadEvent) => { if (live.current.closing && !letGo.current) e.preventDefault(); };
    document.addEventListener('click', onClick, true);
    document.addEventListener('keydown', remember, true);
    const backAgain = holdBack(onPop);
    window.addEventListener('beforeunload', onClose);
    const release = holdSignOut(async () => {
      if (!live.current.closing) return 'clean';
      if (live.current.trySave && await live.current.trySave()) return 'clean';
      return new Promise<'go' | 'stay'>((answer) => setWay({ kind: 'signOut', answer }));
    });
    return () => {
      document.removeEventListener('click', onClick, true); document.removeEventListener('keydown', remember, true);
      backAgain(); window.removeEventListener('beforeunload', onClose); release();
    };
  }, []);

  if (way === null) return null;
  const stay = () => { if (way.kind === 'signOut') way.answer('stay'); setWay(null); };
  const go = () => {
    setWay(null); letGo.current = true;
    if (way.kind === 'link') navigate(way.to); else if (way.kind === 'back') window.history.back(); else way.answer('go');
  };
  return (
    <Modal open title={hw.leave.title} onClose={stay}
      footer={<><Button variant="secondary" onClick={stay}>{hw.leave.stay}</Button><Button variant="destructive" onClick={go}>{hw.leave.go}</Button></>}>
      <p>{way.kind === 'signOut' ? hw.leave.signOut : kept ? hw.leave.kept : hw.leave.lost}</p>
    </Modal>
  );
}

/** Signing out deletes what is still kept in this browser from pages that were left. That is asked about, wherever the button is. */
export function SignOutGuard() {
  const [answer, setAnswer] = useState<((go: boolean) => void) | null>(null);
  useEffect(() => holdCopies(() => new Promise<boolean>((yes) => setAnswer(() => yes))), []);
  if (answer === null) return null;
  const say = (go: boolean) => { setAnswer(null); answer(go); };
  return (
    <Modal open title={hw.leave.copiesTitle} onClose={() => say(false)}
      footer={<><Button variant="secondary" onClick={() => say(false)}>{hw.leave.stay}</Button><Button variant="destructive" onClick={() => say(true)}>{hw.leave.go}</Button></>}>
      <p>{hw.leave.copies}</p>
    </Modal>
  );
}
