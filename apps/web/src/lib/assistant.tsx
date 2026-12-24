/**
 * apps/web/src/lib/assistant.tsx — the assistant's client engine (FT-2 Phase 5, doc 21 §4/§19, doc 23 §15).
 *
 * One provider, mounted once above both shells, owns: the config (is there an assistant for this
 * owner at all), the stored conversation, the ONE running turn and its poll (chained `setTimeout`, never
 * `setInterval`, kept alive with the panel closed), the draft, and every state the as-built API can
 * produce (409 adoption, 400 length, 429, restart, diverted, terminal codes). The panel, the `/start`
 * log and the Settings off-switch only render what is here.
 *
 * Rules that shape the code:
 *  - The assistant TALKS (text), the app SHOWS (cards). Cards are views on app state; none of them
 *    reads from this module's model calls, so they work with the endpoint at 503.
 *  - Stored rows render in `seq` order and are never reordered. The app's own rows (errors, dividers,
 *    app-generated turns) are anchored after the highest `seq` seen when they were added.
 *  - Typed text is never cleared by a failure and never sent automatically.
 *  - Nothing here is `aria-live="assertive"`; nothing here calls a third party.
 */
import {
  createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, type ReactNode,
} from 'react';
import { useLocation } from 'react-router-dom';
import { ApiError } from './api.ts';
import {
  cancelTurn, codePoints, deleteConversation, fetchConfig, fetchConversation, fetchTurn, messageMax,
  postMessage, retryAfterOf, runningTurnOf, TERMINAL,
  type AssistantConfig, type ConversationMessage, type TurnEvent, type TurnView,
} from './assistantApi.ts';
import {
  cardKey, DRAFT_KEY, freezeLog, shownReply, looksPersonal, mergeLog, outcomeLine, readStore, RESTART_KEY, retryAfterText,
  terminalState, unansweredText, writeStore, type LogItem, type LocalItem, type RowSpec,
} from './assistantLog.ts';
import { useSetupOptional, SETUP_STEPS, type SetupStep } from './setup.tsx';
import { useAuth, useToast } from './hooks.tsx';
import { assistantWords } from '../i18n/index.ts';
const a = assistantWords.a;
import { setupWords as hs } from '../i18n/index.ts';
import { main } from '../i18n/index.ts';
const interpolate = main.interpolate;
import { formatNumber } from './format.ts';

/** Mutable so a test can run the poll in milliseconds. Production values are doc 23 §15.5. */
export const assistantTiming = {
  pollMs: 1000, hiddenPollMs: 5000, slowMs: 15_000, backoffMs: [1000, 2000, 4000, 8000] as number[],
  busyDoneMs: 6000, providerDownWindowMs: 5 * 60_000,
};

export type NoteKind = 'down' | 'capUpgrade' | 'capTop' | 'capPlatform';
export type Helper =
  | { kind: 'busy' } | { kind: 'busyDone' } | { kind: 'noNew' } | { kind: 'hourly'; after: number | null } | null;
export type TurnState = { id: string; startedAt: number; adopted: boolean; cancelling: boolean };
export type ConvState = 'idle' | 'loading' | 'ready' | 'error';

export type AssistantValue = {
  /** `loading` until `/config` answered; `unavailable` on any failure (silent: the product must look finished). */
  configState: 'loading' | 'ready' | 'unavailable';
  config: AssistantConfig | null;
  /** The owner can use it right now (available, switched on). The bubble and the mode switch depend on this. */
  usable: boolean;
  /** The bubble is rendered (usable, and not a flipped-off panel that has been closed). */
  bubbleVisible: boolean;
  reloadConfig: () => Promise<void>;

  open: boolean;
  openPanel: (opts?: { welcome?: boolean }) => void;
  closePanel: () => void;
  waiting: number;

  items: LogItem[];
  convState: ConvState;
  reloadConversation: () => Promise<boolean>;
  restartedEmpty: boolean;
  unanswered: string | null;

  turn: TurnState | null;
  slow: boolean;

  draft: string;
  setDraft: (t: string) => void;
  sending: boolean;
  max: number;
  length: number;
  /** `over` also while the server said `message_too_long` for exactly this text. */
  over: boolean;
  send: () => Promise<void>;
  sendText: (text: string) => Promise<void>;
  retry: () => void;
  cancel: () => void;
  inputRef: React.MutableRefObject<HTMLTextAreaElement | null>;
  focusInput: () => void;

  note: NoteKind | null;
  killed: boolean;
  helper: Helper;
  setHelper: (h: Helper) => void;

  appendStepTurn: (step: SetupStep) => void;
  appendOwnerText: (text: string) => void;
  appendAssistantText: (text: string, card?: { kind: string; refId: string | null; step?: string }) => void;
  markChipsDone: () => void;
  chipsDone: boolean;
  newConversation: () => Promise<boolean>;
  dismissNote: () => void;
  signInAgain: () => void;

  /** First-session landing (doc 21 §2.1). `pending` until config and setup both answered. */
  landing: 'pending' | 'start' | 'home';
  landed: () => void;
  /** The owner has written in this conversation, so they have seen what happens to their words. */
  ownerWrote: boolean;
  /** A ready-made question: sent at once, or, before the first message, put in the box under the words about where it goes. */
  offerText: (text: string) => void;
};

const Ctx = createContext<AssistantValue | null>(null);
export const useAssistant = (): AssistantValue => {
  const v = useContext(Ctx);
  if (!v) throw new Error('useAssistant must be used inside <AssistantProvider>');
  return v;
};
export const useAssistantOptional = (): AssistantValue | null => useContext(Ctx);

type NewItem = LogItem extends infer T ? (T extends { id: string } ? Omit<T, 'id'> & { id?: string } : never) : never;

const sleep = (ms: number, wake: { current: (() => void) | null }) => new Promise<void>((resolve) => {
  const t = setTimeout(() => { wake.current = null; resolve(); }, ms);
  wake.current = () => { clearTimeout(t); wake.current = null; resolve(); };
});

export function AssistantProvider({ children }: { children: ReactNode }) {
  const setupCtx = useSetupOptional();
  const toast = useToast();
  const auth = useAuth();
  const location = useLocation();
  const initialPath = useRef(location.pathname);

  const [config, setConfig] = useState<AssistantConfig | null>(null);
  const [configState, setConfigState] = useState<AssistantValue['configState']>('loading');
  const [killed, setKilled] = useState(false);
  const [open, setOpen] = useState(false);
  const [waiting, setWaiting] = useState(0);

  const [frozen, setFrozen] = useState<LogItem[]>([]);
  const [server, setServer] = useState<ConversationMessage[]>([]);
  const [locals, setLocals] = useState<LocalItem[]>([]);
  const [convState, setConvState] = useState<ConvState>('idle');
  const [restartFlag, setRestartFlag] = useState<boolean>(() => readStore(RESTART_KEY) === '1');

  const [turn, setTurn] = useState<TurnState | null>(null);
  const [slow, setSlow] = useState(false);
  const [draft, setDraftState] = useState<string>(() => readStore(DRAFT_KEY) ?? '');
  const [sending, setSending] = useState(false);
  const [serverTooLong, setServerTooLong] = useState<string | null>(null);
  const [note, setNote] = useState<NoteKind | null>(null);
  const [helper, setHelperState] = useState<Helper>(null);
  const [chipsDone, setChipsDone] = useState(false);
  const [landing, setLanding] = useState<'pending' | 'start' | 'home'>(initialPath.current === '/' && !location.hash ? 'pending' : 'home');

  // Refs for the async loops: they must read the latest values, not the render they started in.
  const mounted = useRef(true);
  const pollToken = useRef(0);
  const wake = useRef<(() => void) | null>(null);
  const orderRef = useRef(0);
  const generation = useRef(0);
  const lastSeq = useRef(0);
  const effectsRef = useRef<{ effect: string }[]>([]);
  const frozenRef = useRef(frozen); frozenRef.current = frozen;
  const serverRef = useRef(server); serverRef.current = server;
  const localsRef = useRef(locals); localsRef.current = locals;
  const draftRef = useRef(draft); draftRef.current = draft;
  const turnRef = useRef(turn); turnRef.current = turn;
  const sendingRef = useRef(false);
  const openRef = useRef(open); openRef.current = open;
  const lastSent = useRef<string | null>(null);
  const providerFails = useRef<number[]>([]);
  const welcomed = useRef(false);
  const helperTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const inputRef = useRef<HTMLTextAreaElement | null>(null);
  const setupRef = useRef(setupCtx); setupRef.current = setupCtx;
  const configRef = useRef(config); configRef.current = config;

  const usable = configState === 'ready' && Boolean(config?.available && config.ownerEnabled);
  // A killed assistant keeps its panel (with the one sentence) until the owner closes it; then the bubble goes.
  const bubbleVisible = killed ? open : usable;
  const max = messageMax(config);

  // -------------------------------------------------------------------------------------------
  // small state helpers
  // -------------------------------------------------------------------------------------------
  const setHelper = useCallback((h: Helper) => {
    if (helperTimer.current) clearTimeout(helperTimer.current);
    setHelperState(h);
  }, []);

  const focusInput = useCallback(() => { inputRef.current?.focus(); }, []);

  const addLocal = useCallback((item: NewItem, opts: { transient?: boolean } = {}) => {
    const order = ++orderRef.current;
    const full = { ...item, id: item.id ?? `l${order}` } as LogItem;
    // The ref is updated at once: an event handled in the same tick must see this row (no duplicate cards).
    const next = [...localsRef.current, { item: full, anchor: lastSeq.current, order, ...(opts.transient ? { transient: true } : {}) }];
    localsRef.current = next; setLocals(next);
  }, []);

  const addRow = useCallback((row: RowSpec, ephemeral = false) => {
    addLocal({ type: 'row', row, ...(ephemeral ? { id: `eph${++orderRef.current}` } : {}) });
  }, [addLocal]);

  const setDraft = useCallback((text: string) => {
    setDraftState(text);
    setServerTooLong(null);
    // A draft that looks like it holds an address or a number is never written to the browser (doc 23 §15.9).
    writeStore(DRAFT_KEY, looksPersonal(text) ? null : text);
  }, []);
  const clearDraft = useCallback(() => { setDraftState(''); setServerTooLong(null); writeStore(DRAFT_KEY, null); }, []);

  const applyConversation = useCallback((messages: ConversationMessage[]) => {
    serverRef.current = messages; setServer(messages);
    lastSeq.current = messages.reduce((m, x) => Math.max(m, x.seq), 0);
    // Transient rows (the optimistic owner message, mid-turn cards) are now stored rows.
    const kept = localsRef.current.filter((l) => !l.transient && !l.item.id.startsWith('eph'));
    localsRef.current = kept; setLocals(kept);
  }, []);

  /** Set below: the poll starter, which the first-load retry needs (declared after this callback). */
  const adoptRunning = useRef<(id: string) => void>(() => undefined);
  const firstLoadFailed = useRef(false);

  const reloadConversation = useCallback(async (): Promise<boolean> => {
    try {
      const conv = await fetchConversation();
      if (!mounted.current) return false;
      applyConversation(conv.messages);
      setConvState('ready');
      // The first load failed: this retry is the resume, so a turn that is still running is adopted (review 89 m2).
      if (firstLoadFailed.current) { firstLoadFailed.current = false; if (conv.runningTurnId) adoptRunning.current(conv.runningTurnId); }
      return true;
    } catch {
      if (mounted.current) setConvState((s) => (s === 'ready' ? s : 'error'));
      return false;
    }
  }, [applyConversation]);

  const editor = auth.state.status === 'signedIn' && auth.state.me.user.role !== 'owner';
  const reloadConfig = useCallback(async () => {
    if (editor) { setConfigState('unavailable'); return; }   // the assistant works for the owner
    try {
      const c = await fetchConfig();
      if (!mounted.current) return;
      setConfig(c); setConfigState('ready');
      if (c.available && c.ownerEnabled) setKilled(false);
    } catch {
      if (mounted.current) { setConfig(null); setConfigState('unavailable'); }
    }
  }, [editor]);

  const notifyIfClosed = useCallback(() => { if (!openRef.current) setWaiting((n) => n + 1); }, []);

  // -------------------------------------------------------------------------------------------
  // the poll
  // -------------------------------------------------------------------------------------------
  const allCardKeys = (): Set<string> => {
    const keys = new Set<string>();
    for (const i of mergeLog(frozenRef.current, serverRef.current, localsRef.current)) if (i.type === 'card') keys.add(cardKey(i.kind, i.refId));
    return keys;
  };

  const onEvent = useCallback((ev: TurnEvent) => {
    if (ev.kind === 'effect' && ev.effect) {
      effectsRef.current.push({ effect: ev.effect });
      setupRef.current?.refetch();
    } else if (ev.kind === 'card' && ev.cardKind) {
      if (!allCardKeys().has(cardKey(ev.cardKind, ev.refId))) {
        addLocal({ type: 'card', kind: ev.cardKind, refId: ev.refId }, { transient: true });
      }
    }
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [addLocal]);

  /** `line` is the server's own notice (the poll's `reply`); the app copy is only the fallback for a poll that carried none. */
  const restart = useCallback((line: string | null) => {
    const merged = freezeLog(mergeLog(frozenRef.current, serverRef.current, localsRef.current), ++generation.current);
    const rows: LogItem[] = [
      { id: `r${++orderRef.current}`, type: 'row', row: { tone: 'error', text: line ? shownReply(line) : a.restarted.line, note: a.restarted.note } },
      { id: `r${++orderRef.current}`, type: 'divider', text: a.restarted.divider },
    ];
    setFrozen([...merged, ...rows]);
    setServer([]); setLocals([]); lastSeq.current = 0;
    writeStore(RESTART_KEY, '1'); setRestartFlag(true);
  }, []);

  const onTerminal = useCallback(async (v: TurnView, wasAdopted: boolean) => {
    const effects = effectsRef.current.slice();
    setTurn(null); setSlow(false);
    const t = terminalState(v.status as 'completed' | 'failed' | 'cancelled', v.code);
    if (t.kind === 'restart') {
      // Never refetch here: the new conversation is empty and would erase what the owner is reading.
      restart(v.reply); notifyIfClosed(); setupRef.current?.refetch(); return;
    }
    await reloadConversation();
    setupRef.current?.refetch();
    const outcome = outcomeLine(effects);
    const fill = (tpl: string) => tpl.replace('{outcome}', outcome);
    switch (t.kind) {
      case 'ok': break;
      case 'stopped': addRow({ tone: 'plain', text: fill(a.stopped) }); break;
      case 'error': addRow({ tone: 'error', text: fill(t.text === 'rejected' ? a.err.rejected : a.err.generic), note: a.err.continueScreens, actions: ['retry'] }); break;
      case 'refused': addRow({ tone: 'error', text: a.err.refused }); break;
      case 'cap': setNote(t.cap === 'upgrade' ? 'capUpgrade' : t.cap === 'top' ? 'capTop' : 'capPlatform'); break;
      case 'killed': setKilled(true); void reloadConfig(); break;
      case 'providerDown': {
        const now = Date.now();
        providerFails.current = [...providerFails.current.filter((x) => now - x < assistantTiming.providerDownWindowMs), now];
        addRow({ tone: 'error', text: fill(a.err.generic), note: a.err.continueScreens, actions: ['retry'] });
        if (providerFails.current.length >= 2) setNote('down');
        break;
      }
      default: break;
    }
    notifyIfClosed();
    if (wasAdopted && t.kind !== 'killed') {
      setHelper({ kind: 'busyDone' });
      helperTimer.current = setTimeout(() => setHelperState((h) => (h?.kind === 'busyDone' ? null : h)), assistantTiming.busyDoneMs);
    }
  }, [addRow, notifyIfClosed, reloadConfig, reloadConversation, restart, setHelper]);

  const poll = useCallback(async (id: string, token: number, adopted: boolean) => {
    let after = 0; let failures = 0;
    while (token === pollToken.current && mounted.current) {
      let v: TurnView;
      try {
        v = await fetchTurn(id, after);
        failures = 0;
      } catch (e) {
        if (token !== pollToken.current || !mounted.current) return;
        if (e instanceof ApiError && e.status === 404) {
          // The conversation was cleared elsewhere: stop quietly, show what is stored, free the input.
          setTurn(null); setSlow(false); await reloadConversation(); return;
        }
        if (e instanceof ApiError && e.status === 401) {
          setTurn(null); setSlow(false);
          addRow({ tone: 'error', text: a.err.sessionExpired, actions: ['signIn'] }); return;
        }
        failures += 1;
        const b = assistantTiming.backoffMs;
        await sleep(b[Math.min(failures - 1, b.length - 1)] ?? 8000, wake);
        continue;
      }
      if (token !== pollToken.current || !mounted.current) return;
      for (const ev of v.events) { after = Math.max(after, ev.seq); onEvent(ev); }
      if (TERMINAL.includes(v.status)) { await onTerminal(v, adopted); return; }
      await sleep(document.visibilityState === 'hidden' ? assistantTiming.hiddenPollMs : assistantTiming.pollMs, wake);
    }
  }, [addRow, onEvent, onTerminal, reloadConversation]);

  const startPoll = useCallback((id: string, adopted: boolean) => {
    const token = ++pollToken.current;
    effectsRef.current = [];
    setTurn({ id, startedAt: Date.now(), adopted, cancelling: false });
    setSlow(adopted);
    void poll(id, token, adopted);
  }, [poll]);

  // The "slow" sentence and `עצירה` after 15 s (at once for an adopted turn).
  useEffect(() => {
    if (!turn || slow) return undefined;
    const left = Math.max(0, assistantTiming.slowMs - (Date.now() - turn.startedAt));
    const t = setTimeout(() => setSlow(true), left);
    return () => clearTimeout(t);
  }, [turn, slow]);

  useEffect(() => {
    const onVis = () => { if (document.visibilityState === 'visible') wake.current?.(); };
    document.addEventListener('visibilitychange', onVis);
    return () => document.removeEventListener('visibilitychange', onVis);
  }, []);

  useEffect(() => {
    mounted.current = true;
    return () => { mounted.current = false; pollToken.current += 1; wake.current?.(); if (helperTimer.current) clearTimeout(helperTimer.current); };
  }, []);

  // -------------------------------------------------------------------------------------------
  // load: config, then the stored conversation, then adopt a running turn (resume)
  // -------------------------------------------------------------------------------------------
  useEffect(() => { void reloadConfig(); }, [reloadConfig]);

  useEffect(() => { adoptRunning.current = (id) => startPoll(id, true); }, [startPoll]);
  const resumed = useRef(false);
  useEffect(() => {
    if (!usable || resumed.current) return;
    resumed.current = true;
    setConvState('loading');
    void (async () => {
      try {
        const conv = await fetchConversation();
        if (!mounted.current) return;
        applyConversation(conv.messages); setConvState('ready');
        if (conv.runningTurnId) startPoll(conv.runningTurnId, true);
      } catch { firstLoadFailed.current = true; if (mounted.current) setConvState('error'); }
    })();
  }, [usable, applyConversation, startPoll]);

  // -------------------------------------------------------------------------------------------
  // the landing rule (doc 21 §2.1), decided once per page load
  // -------------------------------------------------------------------------------------------
  useEffect(() => {
    if (landing !== 'pending') return;
    if (configState === 'loading' || !setupCtx || setupCtx.status === 'loading') return;
    const s = setupCtx.setup;
    const first = Boolean(usable && s && !s.complete && (s.lastMode ?? null) === null && s.mode === 'assistant');
    setLanding(first ? 'start' : 'home');
  }, [landing, configState, usable, setupCtx]);
  const landed = useCallback(() => setLanding('home'), []);

  // -------------------------------------------------------------------------------------------
  // sending
  // -------------------------------------------------------------------------------------------
  const clearEphemeral = () => setLocals((prev) => prev.filter((l) => !l.item.id.startsWith('eph')));

  const doSend = useCallback(async (text: string, fromTextarea: boolean) => {
    if (sendingRef.current || turnRef.current) return;
    if (text.trim() === '') return;                       // the server answers an empty message with message_too_long: never send one
    if (codePoints(text) > messageMax(configRef.current)) return;
    sendingRef.current = true; setSending(true);
    lastSent.current = text;
    clearEphemeral();
    if (helperTimer.current) clearTimeout(helperTimer.current);
    setHelperState(null);
    try {
      const res = await postMessage(text);
      writeStore(RESTART_KEY, null); setRestartFlag(false);
      if (res.diverted) {
        // The server kept none of it. Nothing of it may stay on screen or in the browser (orchestrator decision).
        writeStore(DRAFT_KEY, null);
        if (fromTextarea) { setDraftState(''); setServerTooLong(null); }
        await reloadConversation();
      } else {
        if (fromTextarea) clearDraft();
        addLocal({ type: 'owner', text }, { transient: true });
        startPoll(res.turnId, false);
      }
    } catch (err) {
      if (!mounted.current) return;
      if (err instanceof ApiError && err.status === 409 && err.code === 'turn_in_progress') {
        const id = runningTurnOf(err);
        await reloadConversation();
        if (id) startPoll(id, true); else setHelper({ kind: 'busy' });
      } else if (err instanceof ApiError && err.status === 400 && err.code === 'message_too_long') {
        setServerTooLong(text);
        focusInput();
      } else if (err instanceof ApiError && err.status === 429) {
        setHelper({ kind: 'hourly', after: retryAfterOf(err) });
      } else if (err instanceof ApiError && (err.status === 503 || err.code === 'disabled' || err.code === 'owner_off')) {
        setKilled(true); void reloadConfig();
      } else if (err instanceof ApiError && err.status === 401) {
        addRow({ tone: 'error', text: a.err.sessionExpired, actions: ['signIn'] }, true);
      } else {
        addRow({ tone: 'error', text: a.err.sendFailed, actions: ['retry'] }, true);
      }
    } finally { sendingRef.current = false; if (mounted.current) setSending(false); }
  }, [addLocal, addRow, clearDraft, focusInput, reloadConfig, reloadConversation, setHelper, startPoll]);

  const send = useCallback(() => doSend(draftRef.current, true), [doSend]);
  const sendText = useCallback((text: string) => doSend(text, false), [doSend]);

  /**
   * `נסו שוב`: sends again the text the last send was for. `lastSent` is set on every send, so after an answered "A" and a failed
   * "B" it is "B" (the last owner row of the log would be "A"). The log is only the fallback (a reload that lost the ref). Review 89 M1.
   */
  const retry = useCallback(() => {
    let t = lastSent.current;
    if (!t) {
      const items = mergeLog(frozenRef.current, serverRef.current, localsRef.current);
      for (let i = items.length - 1; i >= 0; i -= 1) {
        const it = items[i]!;
        if (it.type === 'owner') { t = it.text; break; }
      }
    }
    if (t) void doSend(t, false);
  }, [doSend]);

  const cancel = useCallback(() => {
    const t = turnRef.current; if (!t) return;
    setTurn({ ...t, cancelling: true });
    void cancelTurn(t.id).catch(() => undefined);            // keep polling: the turn, not this click, decides when it is over
    focusInput();
  }, [focusInput]);

  // -------------------------------------------------------------------------------------------
  // panel, app-generated turns, new conversation
  // -------------------------------------------------------------------------------------------
  const appendAssistantText = useCallback((text: string, card?: { kind: string; refId: string | null; step?: string }) => {
    addLocal({ type: 'assistant', text, app: true });
    if (card) addLocal({ type: 'card', kind: card.kind, refId: card.refId, ...(card.step ? { step: card.step } : {}) });
  }, [addLocal]);

  const appendOwnerText = useCallback((text: string) => addLocal({ type: 'owner', text }), [addLocal]);

  const appendStepTurn = useCallback((step: SetupStep) => {
    const kind = step === 'recipients' ? 'import_upload' : step === 'groups' ? 'group_assign' : 'step_link';
    appendAssistantText(a.start.stepTurn[step], { kind, refId: null, step });
  }, [appendAssistantText]);

  const openPanel = useCallback((opts: { welcome?: boolean } = {}) => {
    setOpen(true); setWaiting(0); setNote((n) => (n === 'down' || n === 'capUpgrade' || n === 'capTop' || n === 'capPlatform' ? null : n));
    const s = setupRef.current?.setup;
    if (opts.welcome !== false && !welcomed.current && s && !s.complete && s.nextStep) {
      welcomed.current = true;
      const k = SETUP_STEPS.indexOf(s.nextStep) + 1;
      const line = interpolate(a.welcomeBack, { k: formatNumber(k), title: hs.stepName[s.nextStep] }).join('');
      // Only a conversation the owner already has gets the welcome-back line; a new one shows its empty state.
      if (serverRef.current.length > 0 || frozenRef.current.length > 0 || s.mode === 'manual') {
        const step = s.nextStep;
        const kind = step === 'recipients' ? 'import_upload' : step === 'groups' ? 'group_assign' : 'step_link';
        appendAssistantText(line, { kind, refId: null, step });
      }
    }
    setTimeout(() => inputRef.current?.focus(), 0);
  }, [appendAssistantText]);
  const closePanel = useCallback(() => setOpen(false), []);

  const newConversation = useCallback(async (): Promise<boolean> => {
    try {
      await deleteConversation();
      setFrozen([]); setServer([]); setLocals([]); lastSeq.current = 0; welcomed.current = false; lastSent.current = null;
      writeStore(RESTART_KEY, null); setRestartFlag(false); setChipsDone(false);
      return true;
    } catch (err) {
      if (err instanceof ApiError && err.status === 409) setHelper({ kind: 'noNew' });
      else toast(a.newConversationConfirm.failed);
      return false;
    }
  }, [setHelper, toast]);

  const dismissNote = useCallback(() => setNote(null), []);
  const signInAgain = useCallback(() => { void auth.refresh(); }, [auth]);
  const markChipsDone = useCallback(() => setChipsDone(true), []);

  // -------------------------------------------------------------------------------------------
  // derived
  // -------------------------------------------------------------------------------------------
  const items = useMemo(() => mergeLog(frozen, server, locals), [frozen, server, locals]);
  const unanswered = useMemo(
    () => (turn || sending || convState !== 'ready' ? null : unansweredText(items)),
    [turn, sending, convState, items]);
  const length = useMemo(() => codePoints(draft), [draft]);
  const over = length > max || serverTooLong === draft;
  const restartedEmpty = restartFlag && items.length === 0;

  const ownerWrote = useMemo(() => items.some((i) => i.type === 'owner' || i.type === 'withheld'), [items]);
  const offerText = useCallback((text: string) => {
    if (ownerWrote) { void sendText(text); return; }
    setDraft(text); setTimeout(() => inputRef.current?.focus(), 0);
  }, [ownerWrote, sendText, setDraft]);

  const value: AssistantValue = {
    configState, config, usable, bubbleVisible, reloadConfig,
    open, openPanel, closePanel, waiting,
    items, convState, reloadConversation, restartedEmpty, unanswered,
    turn, slow,
    draft, setDraft, sending, max, length, over, send, sendText, retry, cancel, inputRef, focusInput,
    note, killed, helper, setHelper,
    appendStepTurn, appendOwnerText, appendAssistantText, markChipsDone, chipsDone, newConversation, dismissNote, signInAgain,
    landing, landed, ownerWrote, offerText,
  };
  return <Ctx.Provider value={value}>{children}</Ctx.Provider>;
}

/** The sentence of the helper slot for a `Helper` state (the default helper is the caller's). */
export function helperText(h: Helper): string | null {
  if (!h) return null;
  switch (h.kind) {
    case 'busy': return a.busy.elsewhere;
    case 'busyDone': return a.busy.done;
    case 'noNew': return a.busy.noNew;
    case 'hourly': return h.after ? a.err.hourlyAfter.replace('{time}', retryAfterText(h.after)) : a.err.hourly;
  }
}
