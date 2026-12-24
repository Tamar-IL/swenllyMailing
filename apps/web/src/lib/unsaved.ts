/**
 * apps/web/src/lib/unsaved.ts — words the server does not have yet, kept in this browser.
 *
 * One entry per person IN a business (`who`, as `whoIsSignedIn` says it), per draft and per open page, so two windows never write over each other. It is written while an
 * edit waits to be saved and removed when the save arrives; signing out removes every entry on this computer. An
 * expired session does not: the same person signs in again and is offered it, and nobody else is ever shown it.
 * A page that is still open in another tab must not write them back after a sign-out: see `markSignedOut`.
 * Every access is guarded: a browser that refuses storage (private windows, a full disk) loses the copy, not the page.
 */
import type { AudienceChoice, EmailDesign } from './api.ts';

export type UnsavedWords = {
  subject: string; body: string; mode: 'designed' | 'text'; subjectB: string | null; design: EmailDesign | null; audience: AudienceChoice;
};
/** `baseVersion` = the stored version the words were written over; `null` for a message that was never saved. */
export type Unsaved = UnsavedWords & {
  v: 1; at: number; baseVersion: number | null;
  /** The name a new message was given before it was saved: a create that did arrive is found by it, not made twice. */
  clientKey?: string;
  /** A save that went out and was not answered. It may have arrived, so it is asked about before these words are saved. */
  pending?: { key: string; body: object } | null;
};
export type UnsavedEntry = { key: string; value: Unsaved };

const PREFIX = 'swenlly.unsaved.v1.';
const KEEP_MS = 14 * 24 * 3_600_000;

export function newClientKey(): string {
  // `randomUUID` exists only on a secure origin.
  if (typeof globalThis.crypto.randomUUID === 'function') return globalThis.crypto.randomUUID();
  const hex = Array.from(globalThis.crypto.getRandomValues(new Uint8Array(16)), (b) => b.toString(16).padStart(2, '0')).join('');
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-4${hex.slice(13, 16)}-a${hex.slice(17, 20)}-${hex.slice(20)}`;
}
/** This page load. Two tabs, and a tab and its duplicate, are different pages. */
export const newPageId = (): string => Math.random().toString(36).slice(2, 12);
export const unsavedKey = (who: string, draftId: string | null, pageId: string): string => `${PREFIX}${who}.${draftId ?? 'new'}.${pageId}`;

const store = (): Storage | null => { try { return globalThis.window?.localStorage ?? null; } catch { return null; } };
const keys = (s: Storage): string[] => Array.from({ length: s.length }, (_, i) => s.key(i)).filter((k): k is string => k !== null && k.startsWith(PREFIX));

// ---- signed out in another tab ----------------------------------------------------------------------
/** Changes at every sign-out in this browser. A page writes nothing once it differs from what its own session began with. */
export const SIGNED_OUT = 'swenlly.signedout.v1';
export const signOutMark = (): string | null => { try { return store()?.getItem(SIGNED_OUT) ?? null; } catch { return null; } };
let mine = signOutMark();
export function markSignedOut(): void { try { store()?.setItem(SIGNED_OUT, newPageId() + newPageId()); } catch { /* the entries are removed either way */ } }
/** This page has a live session again. `mark` was read BEFORE the server was asked, so a sign-out meanwhile still counts. */
export function sessionLives(mark: string | null): void { mine = mark; }

/** Whether the words are really kept: a full or forbidden store must not be described as a copy. */
export function keepUnsaved(key: string, value: Unsaved): boolean {
  try { const s = store(); if (!s || signOutMark() !== mine) return false; s.setItem(key, JSON.stringify(value)); return true; } catch { return false; }
}
export function dropUnsaved(key: string): void { try { store()?.removeItem(key); } catch { /* nothing to remove */ } }
/** Sign-out: whoever uses this computer next finds nothing. */
export function dropAllUnsaved(): void { try { const s = store(); if (s) for (const k of keys(s)) s.removeItem(k); } catch { /* as above */ } }

const readable = (raw: string | null): Unsaved | null => {
  try {
    const v = JSON.parse(raw ?? 'null') as Unsaved | null;
    return v && v.v === 1 && typeof v.at === 'number' && typeof v.subject === 'string' && typeof v.body === 'string'
      && (v.mode === 'text' || v.mode === 'designed') && (v.design === null || Array.isArray(v.design?.blocks)) && v.audience !== undefined
      && (v.clientKey === undefined || typeof v.clientKey === 'string') && (v.pending == null || typeof v.pending.key === 'string') ? v : null;
  } catch { return null; }
};
/** What this person left unsaved in this draft, newest first. Old and unreadable entries of anyone are removed on the way. */
export function listUnsaved(who: string, draftId: string | null, now: number): UnsavedEntry[] {
  try {
    const s = store(); if (!s) return [];
    const theirs = `${PREFIX}${who}.${draftId ?? 'new'}.`, out: UnsavedEntry[] = [];
    for (const key of keys(s)) {
      const value = readable(s.getItem(key));
      if (!value || now - value.at > KEEP_MS) { s.removeItem(key); continue; }
      if (key.startsWith(theirs)) out.push({ key, value });
    }
    return out.sort((a, b) => b.value.at - a.value.at);
  } catch { return []; }
}

// ---- signing out while something is unsaved ---------------------------------------------------------
/** `clean`: the open page has nothing unsaved. `go`: it has, and the owner said to go. */
type Ask = () => Promise<'clean' | 'go' | 'stay'>;
let ask: Ask | null = null;
/** Asked when nothing is open and there are still copies in this browser: signing out deletes them. */
let askCopies: (() => Promise<boolean>) | null = null;
export function holdCopies(fn: () => Promise<boolean>): () => void { askCopies = fn; return () => { if (askCopies === fn) askCopies = null; }; }
const hasCopies = (userId: string): boolean => { try { const s = store(); return s !== null && keys(s).some((k) => k.startsWith(`${PREFIX}${userId}/`)); } catch { return false; } };
/** The open page may hold a sign-out until its words are saved, or the owner says to go. Returns the way to let go. */
export function holdSignOut(fn: Ask): () => void { ask = fn; return () => { if (ask === fn) ask = null; }; }
export const maySignOut = async (who: string | null): Promise<boolean> => {
  const said = ask ? await ask() : 'clean';
  return said === 'clean' ? who === null || !askCopies || !hasCopies(who.split('/')[0]!) || askCopies() : said === 'go';
};

// ---- the Back button while something is unsaved -----------------------------------------------------
type OnBack = (e: PopStateEvent) => void;
let onBack: OnBack | null = null;
/**
 * Listeners on `window` run in the order they were added, capture or not, so this one is added when the app is loaded and
 * not when a page opens: by then the router already listens, and would have left the page before anyone could ask.
 */
globalThis.window?.addEventListener('popstate', (e) => onBack?.(e));
export function holdBack(fn: OnBack): () => void { onBack = fn; return () => { if (onBack === fn) onBack = null; }; }
