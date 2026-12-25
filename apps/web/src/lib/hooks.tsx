/**
 * apps/web/src/lib/hooks.tsx — session, theme, toasts, and the one data-fetching hook.
 *
 * No data-fetching library. The dashboard has one origin, one session and about fifteen read
 * endpoints; `useQuery` below is forty lines and does the four things that actually matter here:
 * it cancels on unmount, it exposes a real error rather than an empty render, it can refetch, and
 * it distinguishes "loading" from "loaded and empty" — which §5.1 requires, because an empty
 * state in this product is a SENTENCE the owner must read, not a blank area.
 */
import { createSequencer, type Sequencer } from './sequence.ts';
import {
  createContext, useCallback, useContext, useEffect, useMemo, useRef, useState,
  type ReactNode,
} from 'react';
import { api, ApiError, getCsrfToken, listenBusinessChanged, listenSessionEnded, setBusiness, setCsrfRenewal, setCsrfToken, type Me, type Renewed } from './api.ts';
import { setBusinessZone } from './zone.ts';
import { followAccountLang } from './language.ts';
import { clearAssistantBrowserState } from './assistantLog.ts';
import { dropAllUnsaved, markSignedOut, maySignOut, sessionLives, signOutMark } from './unsaved.ts';

// ---------------------------------------------------------------------------------------------
// Session
// ---------------------------------------------------------------------------------------------

export type AuthState =
  | { status: 'loading' }
  | { status: 'anonymous' }
  | { status: 'signedIn'; me: Me };

/** Who the live session of this page belongs to: a person IN a business. Kept outside React, for a save made on the way out. */
const whoOf = (me: Me): string => `${me.user.id}/${me.tenant.id}`;
let signedInAs: string | null = null;
export const whoIsSignedIn = (): string | null => signedInAs;

type AuthContextValue = {
  state: AuthState;
  /**
   * Ask who the browser's session belongs to now, without leaving the page. It is taken up only for the same person in the
   * same business; `csrf` is the token of whoever it is, for signing in over them.
   */
  renew: () => Promise<{ now: Renewed; csrf?: string }>;
  /** The same person has another business open: open this page's own again, for the session. False: not possible. */
  returnHere: () => Promise<boolean>;
  /** Another business was opened in this browser: nothing on this page can be saved or loaded any more. */
  businessChanged: boolean;
  /**
   * The session of this page ended: it ran out, they signed out elsewhere, or they were removed from the business. 0 = it lives.
   * It grows when somebody asks again. The page stays as it is, because it may hold words that were not saved.
   */
  sessionEnded: number;
  /** Leave this page for the sign-in screen. What is kept in this browser stays kept. */
  toSignIn: () => void;
  refresh: () => Promise<void>;
  signOut: () => Promise<void>;
};

/** What to load again once the session lives: every request that was refused because it did not. */
const waiting = new Set<() => void>();

export const AuthContext = createContext<AuthContextValue | null>(null);

export function AuthProvider({ children }: { children: ReactNode }) {
  const [state, setState] = useState<AuthState>({ status: 'loading' });
  const [businessChanged, setBusinessChanged] = useState(false);
  useEffect(() => { listenBusinessChanged(() => setBusinessChanged(true)); return () => listenBusinessChanged(() => {}); }, []);
  const [sessionEnded, setSessionEnded] = useState(0);
  useEffect(() => { listenSessionEnded(() => { if (signedInAs !== null) setSessionEnded((n) => n || 1); }); return () => listenSessionEnded(() => {}); }, []);

  const takeUp = useCallback((me: Me, mark: string | null) => {
    setCsrfToken(me.csrfToken);
    setBusiness(me.tenant.id);
    setBusinessZone(me.tenant.timezone);
    setBusinessChanged(false);
    setSessionEnded(0);
    sessionLives(mark);
    signedInAs = whoOf(me);
    setState({ status: 'signedIn', me });
    followAccountLang(me.user.uiLang);
    const again = [...waiting]; waiting.clear(); for (const load of again) load();
  }, []);
  const toSignIn = useCallback(() => {
    setCsrfToken(null); setBusiness(null); clearAssistantBrowserState(); signedInAs = null; waiting.clear();
    setSessionEnded(0); setBusinessChanged(false); setState({ status: 'anonymous' });
  }, []);
  const refresh = useCallback(async () => {
    const mark = signOutMark();
    try {
      const me = await api<Me>('/api/auth/me');
      // The CSRF token is bound to the session, so it is refreshed with identity and never
      // separately — a stale token and a live cookie is the one combination that fails
      // confusingly (the request is rejected while the owner is plainly signed in).
      takeUp(me, mark);
    } catch (err) {
      // Only a 401 means "not signed in". A network failure must NOT bounce the owner to the
      // login screen — that would discard whatever they were doing over a dropped packet.
      // Somebody who was signed in is asked over the page, so nothing on it is lost.
      if (err instanceof ApiError && err.isUnauthorized) { if (signedInAs === null) toSignIn(); else setSessionEnded((n) => n + 1); }
      else setState((prev) => (prev.status === 'signedIn' ? prev : { status: 'anonymous' }));
    }
  }, [takeUp, toSignIn]);

  const asking = useRef<Promise<{ now: Renewed; csrf?: string }> | null>(null);
  const renew = useCallback(() => {
    asking.current ??= (async (): Promise<{ now: Renewed; csrf?: string }> => {
      const mark = signOutMark();
      try {
        const me = await api<Me>('/api/auth/me', { anyBusiness: true });
        if (signedInAs !== whoOf(me)) return { now: signedInAs?.split('/')[0] === me.user.id ? 'otherBusiness' : 'other', csrf: me.csrfToken };
        takeUp(me, mark);
        return { now: 'same' };
      } catch (err) { return { now: err instanceof ApiError && err.isUnauthorized ? 'anonymous' : 'offline' }; }
    })().finally(() => { asking.current = null; });
    return asking.current;
  }, [takeUp]);
  const returnHere = useCallback(async () => {
    const at = await renew(), businessId = signedInAs?.split('/')[1];
    if (at.now !== 'otherBusiness') return at.now === 'same';
    try { await api('/api/businesses/switch', { method: 'POST', body: { businessId }, csrf: at.csrf ?? '', anyBusiness: true }); } catch { return false; }
    return (await renew()).now === 'same';
  }, [renew]);
  useEffect(() => { setCsrfRenewal(async () => (await renew()).now); return () => setCsrfRenewal(null); }, [renew]);

  const signOut = useCallback(async () => {
    if (!(await maySignOut(signedInAs))) return;
    setBusiness(null);   // signing out is for the person, whichever business this page still shows
    const logout = () => api('/api/auth/logout', { method: 'POST', csrf: getCsrfToken() ?? 'bootstrap' });
    try {
      await logout().catch(async (err: unknown) => {
        // The token of a page whose business changed since: take a fresh one, or the session would stay open behind the login screen.
        if (!(err instanceof ApiError) || err.status !== 403) throw err;
        setCsrfToken((await api<Me>('/api/auth/me')).csrfToken);
        await logout();
      });
    } catch { /* sign out regardless */ }
    setCsrfToken(null);
    clearAssistantBrowserState();
    signedInAs = null;
    markSignedOut();
    dropAllUnsaved();
    setState({ status: 'anonymous' });
  }, []);

  useEffect(() => { void refresh(); }, [refresh]);

  const value = useMemo(() => ({ state, businessChanged, sessionEnded, toSignIn, refresh, renew, returnHere, signOut }), [state, businessChanged, sessionEnded, toSignIn, refresh, renew, returnHere, signOut]);
  return <AuthContext.Provider value={value}>{children}</AuthContext.Provider>;
}

export function useAuth(): AuthContextValue {
  const ctx = useContext(AuthContext);
  if (!ctx) throw new Error('useAuth must be used inside <AuthProvider>');
  return ctx;
}

/** The signed-in principal. Only call inside the authenticated shell. */
export function useMe(): Me {
  const { state } = useAuth();
  if (state.status !== 'signedIn') throw new Error('useMe called while not signed in');
  return state.me;
}

/** Whether the signed-in person owns the open business. An editor prepares; the server refuses the rest (`editorAccess.ts`). */
export function useIsOwner(): boolean {
  const state = useContext(AuthContext)?.state;
  return state?.status !== 'signedIn' || state.me.user.role === 'owner';
}
/** The signed-in address, for a label; empty while nobody is signed in. */
export function useMyAddress(): string {
  const state = useContext(AuthContext)?.state;
  return state?.status === 'signedIn' ? state.me.user.email : '';
}
/** What only the owner may do is left out for an editor. The server refuses it either way. */
export function OwnerOnly({ children, instead = null }: { children: ReactNode; instead?: ReactNode }) { return useIsOwner() ? <>{children}</> : <>{instead}</>; }

// ---------------------------------------------------------------------------------------------
// Data
// ---------------------------------------------------------------------------------------------

export type Query<T> = {
  data: T | null;
  error: ApiError | null;
  loading: boolean;
  refetch: () => void;
  supersede: () => void;
};

/**
 * Fetch one endpoint. `path` is the dependency: a screen changing its filter changes the path,
 * which refetches, which is the whole state machine.
 *
 * `pollMs` exists for exactly two callers — the heartbeat (L7) and the self-test narration (L2),
 * both of which are about "is this happening right now". Nothing else in the product polls.
 */
export function useQuery<T>(path: string | null, opts: { pollMs?: number } = {}): Query<T> {
  const [data, setData] = useState<T | null>(null);
  const [error, setError] = useState<ApiError | null>(null);
  const [loading, setLoading] = useState<boolean>(path !== null);
  const [nonce, setNonce] = useState(0);
  const latest = useRef(0);
  const seqRef = useRef<Sequencer | null>(null);
  if (seqRef.current === null) seqRef.current = createSequencer();
  const sequencer = seqRef.current;

  const refetch = useCallback(() => setNonce((n) => n + 1), []);
  // An action's response is newer than any poll already in flight: call this when applying it.
  const supersede = useCallback(() => sequencer.supersede(), [sequencer]);

  useEffect(() => {
    if (path === null) { setData(null); setLoading(false); return; }
    const requestId = ++latest.current;
    const controller = new AbortController();
    let timer: ReturnType<typeof setInterval> | undefined;

    const run = async (showSpinner: boolean) => {
      if (showSpinner) setLoading(true);
      // Every run, poll or not, takes a sequence number. A response is applied only if nothing
      // newer (a later poll's answer, or an action's `supersede()`) has been applied since this
      // run started, so a slow poll cannot roll the screen back over a fresher state.
      const seq = sequencer.start();
      try {
        const result = await api<T>(path, { signal: controller.signal });
        // A response from a superseded request must not overwrite a newer one: the owner types
        // in the search box faster than the network answers.
        if (requestId !== latest.current) return;
        if (!sequencer.accept(seq)) return;
        setData(result);
        setError(null);
      } catch (err) {
        if (requestId !== latest.current) return;
        if (err instanceof ApiError && err.isUnauthorized) waiting.add(refetch);
        if (err instanceof ApiError) setError(err);
        else if ((err as { name?: string }).name !== 'AbortError') {
          setError(new ApiError(0, 'error', String(err)));
        }
      } finally {
        if (requestId === latest.current) setLoading(false);
      }
    };

    void run(true);
    // A poll refreshes WITHOUT the spinner: flashing "טוען…" every two seconds would make a
    // working system look unstable, which is the exact opposite of L7's job.
    if (opts.pollMs) timer = setInterval(() => void run(false), opts.pollMs);

    return () => { controller.abort(); waiting.delete(refetch); if (timer) clearInterval(timer); };
  }, [path, nonce, opts.pollMs, sequencer, refetch]);

  return { data, error, loading, refetch, supersede };
}

// ---------------------------------------------------------------------------------------------
// Theme
// ---------------------------------------------------------------------------------------------

export type ThemeChoice = 'system' | 'light' | 'dark';
const THEME_KEY = 'swenlly.theme';

/**
 * Three states, not two. "System" is the default and it is a real choice: the token block has an
 * automatic `prefers-color-scheme` branch AND a `[data-theme]` override, so a viewer who has
 * never touched the control follows their device.
 *
 * `localStorage` can throw outright (a browser configured to block site data), so every access
 * is guarded and the failure is a light theme, not a blank screen.
 */
export function useTheme(): [ThemeChoice, (next: ThemeChoice) => void] {
  const [choice, setChoice] = useState<ThemeChoice>(() => {
    try {
      const stored = localStorage.getItem(THEME_KEY);
      return stored === 'light' || stored === 'dark' ? stored : 'system';
    } catch { return 'system'; }
  });

  useEffect(() => {
    const root = document.documentElement;
    if (choice === 'system') root.removeAttribute('data-theme');
    else root.setAttribute('data-theme', choice);
    try {
      if (choice === 'system') localStorage.removeItem(THEME_KEY);
      else localStorage.setItem(THEME_KEY, choice);
    } catch { /* a per-viewer convenience; not worth an error state */ }
  }, [choice]);

  return [choice, setChoice];
}

// ---------------------------------------------------------------------------------------------
// Toasts (visual §4.16) — one at a time; a second replaces the first
// ---------------------------------------------------------------------------------------------

type ToastValue = { message: string; id: number } | null;
const ToastContext = createContext<{ toast: ToastValue; show: (m: string) => void } | null>(null);

export function ToastProvider({ children }: { children: ReactNode }) {
  const [toast, setToast] = useState<ToastValue>(null);
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);

  const show = useCallback((message: string) => {
    if (timer.current) clearTimeout(timer.current);
    setToast({ message, id: Date.now() });
    timer.current = setTimeout(() => setToast(null), 4000);
  }, []);

  useEffect(() => () => { if (timer.current) clearTimeout(timer.current); }, []);

  const value = useMemo(() => ({ toast, show }), [toast, show]);
  return <ToastContext.Provider value={value}>{children}</ToastContext.Provider>;
}

export function useToast(): (message: string) => void {
  const ctx = useContext(ToastContext);
  return ctx?.show ?? (() => { /* outside a provider a toast is a no-op, never a crash */ });
}

export function useToastValue(): ToastValue {
  return useContext(ToastContext)?.toast ?? null;
}

/** §5.2's sticky offline bar. Never red — being offline is not an error. */
export function useOnline(): boolean {
  const [online, setOnline] = useState(() =>
    (typeof navigator === 'undefined' ? true : navigator.onLine));
  useEffect(() => {
    const up = () => setOnline(true);
    const down = () => setOnline(false);
    window.addEventListener('online', up);
    window.addEventListener('offline', down);
    return () => { window.removeEventListener('online', up); window.removeEventListener('offline', down); };
  }, []);
  return online;
}

/** A clock that ticks, for relative times that must age on a screen left open (L7). */
export function useNow(intervalMs = 30_000): Date {
  const [now, setNow] = useState(() => new Date());
  useEffect(() => {
    const timer = setInterval(() => setNow(new Date()), intervalMs);
    return () => clearInterval(timer);
  }, [intervalMs]);
  return now;
}
