/**
 * apps/web/src/lib/assistantLog.ts — the pure parts of the assistant log (FT-2 Phase 5): how stored
 * rows and the app's own rows are merged into one ordered list, the outcome line, the code-to-state
 * map of doc 23 §15.5, and the draft-safety checks. No React, no fetch, so each rule has a unit test.
 */
import type { ConversationMessage } from './assistantApi.ts';
import { plural } from './format.ts';
import { assistantWords } from '../i18n/index.ts';
import { serverLines } from '../i18n/message.he.ts';
const a = assistantWords.a;

// ---------------------------------------------------------------------------------------------
// The log
// ---------------------------------------------------------------------------------------------

export type RowAction = 'retry' | 'newConversation' | 'signIn' | 'goManual';
export type RowSpec = {
  /** `error` is the warning-tint row (never red); `plain` is a quiet start-aligned row. */
  tone: 'error' | 'plain';
  text: string;
  /** A second, smaller line (fs-200). */
  note?: string;
  actions?: readonly RowAction[];
};

export type LogItem =
  | { id: string; type: 'owner'; text: string }
  | { id: string; type: 'withheld'; removedLines: number }
  | { id: string; type: 'assistant'; text: string; app?: boolean }
  | { id: string; type: 'card'; kind: string; refId: string | null; step?: string }
  | { id: string; type: 'notice'; effects: { effect: string; ref_id: string | null }[] }
  | { id: string; type: 'row'; row: RowSpec }
  | { id: string; type: 'divider'; text: string };

/** An item the app added itself. `anchor` = the highest stored `seq` when it was added; it sorts just after it. */
export type LocalItem = { item: LogItem; anchor: number; order: number; transient?: boolean };

/** A line the server wrote itself, in the screen's language; anything the model wrote is shown as it came. */
export function shownReply(text: string): string {
  const key = (Object.keys(serverLines) as (keyof typeof serverLines)[]).find((k) => serverLines[k] === text);
  return key ? assistantWords.fixedLines[key] : text;
}

/** Stored rows render in `seq` order and nothing here reorders them (the backend owns the order). */
export function fromServer(messages: readonly ConversationMessage[]): { key: number; item: LogItem }[] {
  const out: { key: number; item: LogItem }[] = [];
  for (const m of messages) {
    const id = `s${m.seq}`;
    if (m.role === 'owner') {
      if (m.diverted === true) out.push({ key: m.seq, item: { id, type: 'withheld', removedLines: m.removedLines } });
      else out.push({ key: m.seq, item: { id, type: 'owner', text: m.text } });
    } else if (m.role === 'assistant') out.push({ key: m.seq, item: { id, type: 'assistant', text: shownReply(m.text) } });
    else if (m.role === 'card') out.push({ key: m.seq, item: { id, type: 'card', kind: m.kind, refId: m.id } });
    else if (m.role === 'notice' && Array.isArray(m.effects) && m.effects.length > 0) {
      out.push({ key: m.seq, item: { id, type: 'notice', effects: m.effects } });
    }
  }
  return out;
}

/**
 * The pre-restart log, kept on screen. Stored rows of the NEW conversation restart at seq 1, so every frozen id gets the
 * generation of the freeze as a prefix (a second restart prefixes again: the ids of two frozen generations never meet). QA 88 D-2.
 */
export function freezeLog(items: readonly LogItem[], generation: number): LogItem[] {
  return items.map((i) => ({ ...i, id: `g${generation}:${i.id}` }) as LogItem);
}

export function mergeLog(frozen: readonly LogItem[], server: readonly ConversationMessage[], locals: readonly LocalItem[]): LogItem[] {
  const all = [
    ...fromServer(server),
    ...locals.map((l) => ({ key: l.anchor + 0.5 + l.order * 1e-6, item: l.item })),
  ].sort((x, y) => x.key - y.key);
  return [...frozen, ...all.map((x) => x.item)];
}

export const cardKey = (kind: string, refId: string | null): string => `${kind}:${refId ?? ''}`;

/** The unanswered-message rule of doc 23 §15.5: a non-diverted owner message with nothing after it. */
export function unansweredText(items: readonly LogItem[]): string | null {
  // Lines the APP added (the welcome-back line and its step card) are not an answer to the owner's message.
  let i = items.length - 1;
  while (i >= 0) {
    const it = items[i]!;
    if ((it.type === 'assistant' && it.app === true) || (it.type === 'card' && it.step !== undefined)) i -= 1; else break;
  }
  const last = items[i];
  return last && last.type === 'owner' ? last.text : null;
}

// ---------------------------------------------------------------------------------------------
// Outcome line (doc 21 §4.5, M9)
// ---------------------------------------------------------------------------------------------

export type Effect = { effect: string };

export function outcomeLine(effects: readonly Effect[]): string {
  const count = (names: readonly string[]) => effects.filter((e) => names.includes(e.effect)).length;
  const kinds: string[] = [];
  const draft = count(['draft_created', 'draft_updated']);
  const template = count(['template_created', 'template_updated']);
  const group = count(['group_created']);
  const imp = count(['import_staged']);
  const test = count(['test_queued']);
  if (draft) kinds.push(plural(draft, a.outcome.draft));
  if (template) kinds.push(plural(template, a.outcome.template));
  if (group) kinds.push(plural(group, a.outcome.group));
  if (imp) kinds.push(plural(imp, a.outcome.import));
  if (kinds.length === 0) return test ? a.outcome.testOnly : a.outcome.nothing;
  const base = a.outcome.prepared.replace('{kinds}', kinds.join(a.outcome.kindSeparator));
  return test ? `${base} ${a.outcome.testAdded}` : base;
}

export function retryAfterText(seconds: number): string {
  if (seconds < 60) return a.err.underMinute;
  return plural(Math.ceil(seconds / 60), a.err.minutes);
}

// ---------------------------------------------------------------------------------------------
// The terminal code map (doc 23 §15.5). Every code in apps/api errors.ts has a row.
// ---------------------------------------------------------------------------------------------

export type TerminalState =
  | { kind: 'ok' }
  | { kind: 'stopped' }
  | { kind: 'error'; text: 'generic' | 'rejected'; retry: boolean }
  | { kind: 'refused' }
  | { kind: 'restart' }
  | { kind: 'cap'; cap: 'upgrade' | 'top' | 'platform' }
  | { kind: 'killed' }
  | { kind: 'providerDown' };

export function terminalState(status: 'completed' | 'failed' | 'cancelled', code: string | null): TerminalState {
  if (status === 'cancelled') return { kind: 'stopped' };
  if (status === 'completed' && !code) return { kind: 'ok' };
  switch (code) {
    case 'cancelled': return { kind: 'stopped' };
    case 'refused': return { kind: 'refused' };
    // Both end with the server having archived the conversation and written its fixed notice into it: the screen restarts the same way.
    case 'egress_blocked': case 'context_too_long': case 'history_rejected': return { kind: 'restart' };
    case 'cost_cap_upgrade': return { kind: 'cap', cap: 'upgrade' };
    case 'cost_cap_top_plan': return { kind: 'cap', cap: 'top' };
    case 'cost_cap_platform': return { kind: 'cap', cap: 'platform' };
    case 'disabled': case 'owner_off': return { kind: 'killed' };
    case 'provider_unavailable': return { kind: 'providerDown' };
    case 'result_rejected': return { kind: 'error', text: 'rejected', retry: true };
    // deadline, timeout, internal, overloaded, rate_limited and any code this build does not know: the generic row.
    default: return { kind: 'error', text: 'generic', retry: true };
  }
}

// ---------------------------------------------------------------------------------------------
// Draft safety (orchestrator decision: the draft may hold a pasted address)
// ---------------------------------------------------------------------------------------------

const ADDRESS_LIKE = /[^\s@]+@[^\s@]+\.[^\s@]+/;
const NUMBER_LIKE = /\d[\d\s\-().]{5,}\d/;

/** A coarse client check; the server gate stays the authority. A draft that matches is never written to sessionStorage. */
export const looksPersonal = (text: string): boolean => ADDRESS_LIKE.test(text) || NUMBER_LIKE.test(text);

export const DRAFT_KEY = 'swenlly.assistant.draft';
export const RESTART_KEY = 'swenlly.assistant.restarted';

export function readStore(key: string): string | null {
  try { return window.sessionStorage.getItem(key); } catch { return null; }
}
export function writeStore(key: string, value: string | null): void {
  try {
    if (value === null || value === '') window.sessionStorage.removeItem(key);
    else window.sessionStorage.setItem(key, value);
  } catch { /* in-memory only */ }
}

/** Sign-out (or a 401 that ends the session): the next owner on this tab must not see the last one's half-typed message. Code review 89 m1. */
export function clearAssistantBrowserState(): void {
  writeStore(DRAFT_KEY, null);
  writeStore(RESTART_KEY, null);
}
