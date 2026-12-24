/**
 * Choosing the screen language (design 27 §2). The words are fixed when the page loads, so a change saves what is unsaved,
 * remembers the choice and loads the page again. A signed-in choice is kept on the account; one made before signing in is
 * remembered for this browser and written to the account at sign-in. After sign-in the account wins.
 */
import { useEffect, useRef } from 'react';
import { api } from './api.ts';
import { currentLang, LANG_KEY, type Lang } from '../i18n/lang.ts';

const CHOSEN = 'swenlly.lang.chosen';
const RELOADED = 'swenlly.lang.reloaded';

const keep = (store: () => Storage, key: string, value: string | null): void => {
  try { if (value === null) store().removeItem(key); else store().setItem(key, value); } catch { /* storage blocked: the choice lasts for this page */ }
};
const read = (store: () => Storage, key: string): string | null => { try { return store().getItem(key); } catch { return null; } };

/** Replaced by tests: happy-dom cannot reload a page. */
export const page = { reload: (): void => window.location.reload() };

const flushers = new Set<() => Promise<unknown>>();
/** A screen that saves by itself sends its waiting edit before the page is loaded again. */
export function useFlushBeforeReload(flush: () => Promise<unknown>): void {
  const ref = useRef(flush);
  ref.current = flush;
  useEffect(() => {
    const mine = () => ref.current();
    flushers.add(mine);
    return () => { flushers.delete(mine); };
  }, []);
}

const save = (lang: Lang): Promise<unknown> => api('/api/account/language', { method: 'POST', body: { lang } });

export async function chooseLang(lang: Lang, signedIn: boolean): Promise<void> {
  if (lang === currentLang()) return;
  await Promise.allSettled([...flushers].map((f) => f()));
  keep(() => localStorage, LANG_KEY, lang);
  // Not saved to the account (offline, say): remembered as "just chosen" so the next load saves it instead of undoing it.
  const saved = signedIn && await save(lang).then(() => true, () => false);
  if (!saved) keep(() => sessionStorage, CHOSEN, lang);
  page.reload();
}

/** Called with the signed-in identity: `theirs` is the account's language, null when never chosen. */
export function followAccountLang(theirs: Lang | null | undefined): void {
  if (theirs === undefined) return;
  const chosen = read(() => sessionStorage, CHOSEN) as Lang | null;
  if (chosen) {
    keep(() => sessionStorage, CHOSEN, null);
    if (chosen !== theirs) void save(chosen).catch(() => {});
    return;
  }
  if (theirs === null) {
    if (currentLang() !== 'he') void save(currentLang()).catch(() => {});
    return;
  }
  if (theirs === currentLang()) { keep(() => sessionStorage, RELOADED, null); return; }
  // Once: a browser that will not keep the choice must not reload for ever.
  if (read(() => sessionStorage, RELOADED) === theirs) return;
  keep(() => localStorage, LANG_KEY, theirs);
  keep(() => sessionStorage, RELOADED, theirs);
  if (read(() => localStorage, LANG_KEY) === theirs && read(() => sessionStorage, RELOADED) === theirs) page.reload();
}
