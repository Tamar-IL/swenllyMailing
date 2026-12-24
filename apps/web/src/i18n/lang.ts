/**
 * The interface language: fixed when the page loads (design 27 §2), so words read at module level stay right. Switching saves
 * and reloads (`lib/language.ts`). Only `dirOf` knows which way a language runs.
 *
 * This is the SCREENS' language. Nothing a reader receives is ever chosen by it.
 */
export type Lang = 'he' | 'en';
export const LANG_KEY = 'swenlly.lang';
/** Each language in its own name, the same on every screen. */
export const LANG_NAMES: Record<Lang, string> = { he: 'עברית', en: 'English' };
export const dirOf = (lang: Lang): 'rtl' | 'ltr' => (lang === 'he' ? 'rtl' : 'ltr');

/** The choice made in this browser. Hebrew otherwise: nothing is guessed from the browser. */
export function storedLang(): Lang {
  try { return localStorage.getItem(LANG_KEY) === 'en' ? 'en' : 'he'; } catch { return 'he'; }
}

let current: Lang = 'he';
export const currentLang = (): Lang => current;
/** Called once, by `loadWords`, before any screen is drawn. */
export function applyLang(lang: Lang): void {
  current = lang;
  if (typeof document === 'undefined') return;
  document.documentElement.lang = lang;
  document.documentElement.dir = dirOf(lang);
}
