/**
 * apps/web/src/lib/setup.tsx — the one read of the setup state (FT-2 Phase 3, doc 20 §5).
 *
 * Progress is DERIVED ON THE SERVER from the owner's real records. This module holds no copy that
 * could disagree with it: the provider keeps exactly what `GET /api/setup` last returned (a skip or
 * unskip answers with the same body and replaces it), and every screen — Home checklist, the strip —
 * reads from here. A route change refetches, so a step finished on another screen shows up at once.
 *
 * The only thing stored in the browser is the strip's dismissal, and only for the browser session
 * (doc 21 §1: "per-session"). It hides the strip; it never changes progress.
 *
 * `GET /api/setup` is owner-only. Any other user gets 403 `owner_only`: that is not an error to show,
 * it is "this person has no setup" — `status: 'forbidden'`, and every setup surface renders nothing.
 */
import {
  createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, type ReactNode,
} from 'react';
import { useLocation } from 'react-router-dom';
import { api, ApiError } from './api.ts';
import { useAuth, useToast } from './hooks.tsx';
import { setupWords as heSetup } from '../i18n/index.ts';

export const SETUP_STEPS = ['recipients', 'groups', 'template', 'test_email'] as const;
export type SetupStep = (typeof SETUP_STEPS)[number];
export type SetupMode = 'assistant' | 'manual';
export type SetupStatus = 'done' | 'in_progress' | 'skipped' | 'expired' | 'not_started';

/** Exactly the API's shape (apps/api/src/domain/setup/state.ts `SetupState`). */
export type SetupStepState = {
  step: SetupStep; status: SetupStatus; count: number; readyExpiresAt: string | null;
  /** Only when `expired`: when the held list was deleted. */
  expiredAt: string | null;
  /** Recipients, when `done`: people saved / people who confirmed. */
  savedCount: number | null; confirmedCount: number | null;
  /** Template, when `done`: the most recently saved template's name. */
  latestName: string | null;
  /**
   * Fix round (doc 24, gates 76/77). Exactly the API's names (state.ts), optional only so a response
   * from an older server still reads:
   * recipients, done: ACTIVE non-test subscribers (an email sign-up counts, founder F-H);
   * recipients: the live staged batch the row must open (never a fresh upload screen);
   * test_email: the unconfirmed test send (queued or sent) and the address it REALLY went to, and
   * the address of the latest confirmed one (never assumed to be the owner's login).
   */
  activeSubscribers: number | null;
  openBatchId: string | null;
  /** recipients: a saved list nobody on it was invited from yet, and whether it waits for our approval. */
  held?: { batchId: string | null; waitingForApproval: boolean } | null;
  pendingTest: { id: string; status: 'queued' | 'sent'; sentTo: string | null } | null;
  confirmedTo: string | null;
};
export type SetupState = {
  steps: SetupStepState[]; total: number; completedCount: number; complete: boolean; nextStep: SetupStep | null;
  /** False while import commit is off (flag, trial, billing, capacity): the copy about a held list must not blame the owner. Absent = true. */
  commitAvailable: boolean;
  /** The EFFECTIVE mode ('manual' whenever the assistant is unavailable). Optional: an older server omits it. */
  mode?: SetupMode;
  /** What is stored; `null` = the owner never chose. */
  lastMode?: SetupMode | null;
};

/** Where a row sends the owner. Every in-progress row lands on the screen that shows the waiting item. */
export function stepHref(s: Pick<SetupStepState, 'step' | 'status' | 'openBatchId' | 'held'>): string {
  if (s.step === 'recipients' && s.status === 'in_progress' && s.openBatchId) return `/subscribers/import/${s.openBatchId}`;
  if (s.step === 'recipients' && s.status === 'in_progress' && s.held?.batchId) return `/subscribers/import/${s.held.batchId}`;
  return heSetup.stepPath[s.step];
}

export const isFinished = (status: SetupStatus): boolean => status === 'done' || status === 'skipped';

/** Which setup steps a screen belongs to (doc 21 §1: נרשמים, קבוצות, תבניות, composer). */
export function stepsForPath(pathname: string): SetupStep[] {
  if (pathname === '/subscribers') return ['recipients'];
  if (pathname.startsWith('/subscribers/groups')) return ['groups'];
  if (pathname.startsWith('/broadcasts/templates')) return ['template', 'test_email'];
  if (pathname === '/broadcasts/new') return ['template', 'test_email'];
  if (pathname === '/setup/test-email') return ['test_email'];
  return [];
}

export type SetupContextValue = {
  status: 'loading' | 'ready' | 'forbidden' | 'error';
  setup: SetupState | null;
  refetch: () => void;
  /** The step whose skip/unskip request is in flight, if any. */
  busyStep: SetupStep | null;
  /** Resolves true on success; false when the server refused (the caller shows `skipFailed`). */
  setSkipped: (step: SetupStep, skipped: boolean) => Promise<boolean>;
  /** `PATCH /api/setup/mode` (doc 23 §15.6). Resolves the EFFECTIVE mode the server answered, or null on failure (a failure never blocks the owner). */
  setMode: (mode: SetupMode) => Promise<SetupMode | null>;
  stripDismissed: boolean;
  dismissStrip: () => void;
};

const SetupContext = createContext<SetupContextValue | null>(null);

const DISMISS_KEY = 'swenlly.setupStrip.dismissed';
const readDismissed = (): boolean => {
  try { return window.sessionStorage.getItem(DISMISS_KEY) === '1'; } catch { return false; }
};

export function SetupProvider({ children }: { children: ReactNode }) {
  const location = useLocation();
  const toast = useToast();
  const auth = useAuth().state;
  const mine = auth.status !== 'signedIn' || auth.me.user.role === 'owner';   // setting up is the owner's: an editor never asks
  const [status, setStatus] = useState<SetupContextValue['status']>(mine ? 'loading' : 'forbidden');
  const [setup, setSetup] = useState<SetupState | null>(null);
  const [nonce, setNonce] = useState(0);
  const [busyStep, setBusyStep] = useState<SetupStep | null>(null);
  const [stripDismissed, setStripDismissed] = useState<boolean>(readDismissed);
  const latest = useRef(0);
  const wasComplete = useRef<boolean | null>(null);

  const apply = useCallback((next: SetupState) => {
    // The toast fires on the transition only: opening the app with a finished setup says nothing.
    if (wasComplete.current === false && next.complete) toast(heSetup.setupList.completeToast);
    wasComplete.current = next.complete;
    setSetup(next);
    setStatus('ready');
  }, [toast]);

  useEffect(() => {
    if (!mine) return;
    const id = ++latest.current;
    const controller = new AbortController();
    api<{ setup: SetupState }>('/api/setup', { signal: controller.signal })
      .then((body) => { if (id === latest.current) apply(body.setup); })
      .catch((err: unknown) => {
        if (id !== latest.current || (err as { name?: string }).name === 'AbortError') return;
        if (err instanceof ApiError && err.status === 403) { setSetup(null); setStatus('forbidden'); return; }
        // A failed REFRESH keeps what we last knew; only a first load becomes an error.
        setStatus((prev) => (prev === 'ready' ? prev : 'error'));
      });
    return () => controller.abort();
  }, [location.pathname, nonce, apply, mine]);

  const refetch = useCallback(() => setNonce((n) => n + 1), []);

  const setSkipped = useCallback(async (step: SetupStep, skipped: boolean): Promise<boolean> => {
    setBusyStep(step);
    try {
      const body = await api<{ setup: SetupState }>(`/api/setup/${step}/${skipped ? 'skip' : 'unskip'}`, { method: 'POST' });
      latest.current += 1; // the answer is newer than any read still in flight
      apply(body.setup);
      return true;
    } catch (err) {
      if (err instanceof ApiError && err.status === 403) { setSetup(null); setStatus('forbidden'); }
      return false;
    } finally { setBusyStep(null); }
  }, [apply]);

  const setMode = useCallback(async (mode: SetupMode): Promise<SetupMode | null> => {
    try {
      const body = await api<{ setup: SetupState }>('/api/setup/mode', { method: 'PATCH', body: { mode } });
      latest.current += 1;
      apply(body.setup);
      return body.setup.mode ?? mode;
    } catch { return null; }
  }, [apply]);

  const dismissStrip = useCallback(() => {
    setStripDismissed(true);
    try { window.sessionStorage.setItem(DISMISS_KEY, '1'); } catch { /* in-memory only */ }
  }, []);

  const value = useMemo<SetupContextValue>(() => ({
    status, setup, refetch, busyStep, setSkipped, setMode, stripDismissed, dismissStrip,
  }), [status, setup, refetch, busyStep, setSkipped, setMode, stripDismissed, dismissStrip]);

  return <SetupContext.Provider value={value}>{children}</SetupContext.Provider>;
}

export function useSetup(): SetupContextValue {
  const ctx = useContext(SetupContext);
  if (!ctx) throw new Error('useSetup must be used inside <SetupProvider>');
  return ctx;
}

/** For surfaces that also render outside the signed-in shell (and in tests): `null` instead of a throw. */
export function useSetupOptional(): SetupContextValue | null {
  return useContext(SetupContext);
}
