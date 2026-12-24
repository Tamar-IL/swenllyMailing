/** Choosing the screen language: what is remembered, what is saved, when the page is loaded again, and that it cannot loop. */
import './helpers/dom.tsx';
// The helper leaves the two stores on the window; the code under test reads the globals.
for (const k of ['localStorage', 'sessionStorage'] as const) Object.defineProperty(globalThis, k, { value: (globalThis as unknown as { window: Record<string, unknown> }).window[k], configurable: true });
import { after, beforeEach, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { chooseLang, followAccountLang, page } from '../src/lib/language.ts';
import { applyLang, LANG_KEY, storedLang } from '../src/i18n/lang.ts';
import { loadWords, setupWords } from '../src/i18n/index.ts';
import { formatDate, formatNumber, formatRelative } from '../src/lib/format.ts';

let reloads = 0;
let posts: unknown[] = [];
let online = true;
page.reload = () => { reloads += 1; };
const realFetch = globalThis.fetch;
globalThis.fetch = (async (_url: string, init: { body?: string }) => {
  if (!online) throw new Error('offline');
  posts.push(JSON.parse(init.body ?? 'null'));
  return new Response('{}', { status: 200 });
}) as typeof fetch;

beforeEach(() => { reloads = 0; posts = []; online = true; localStorage.clear(); sessionStorage.clear(); applyLang('he'); });
after(() => { globalThis.fetch = realFetch; });

describe('the screen language', () => {
  it('is Hebrew until chosen, whatever the browser says', () => {
    assert.equal(storedLang(), 'he');
    localStorage.setItem(LANG_KEY, 'fr');
    assert.equal(storedLang(), 'he');
  });
  it('a signed-in choice is remembered, saved to the account and loads the page again', async () => {
    await chooseLang('en', true);
    assert.deepEqual([storedLang(), posts, reloads], ['en', [{ lang: 'en' }], 1]);
  });
  it('a choice before signing in is saved at sign-in, and wins over the account that once', async () => {
    await chooseLang('en', false);
    assert.deepEqual([posts, reloads], [[], 1]);
    applyLang('en');
    followAccountLang('he');
    assert.deepEqual([posts, reloads], [[{ lang: 'en' }], 1]);
  });
  it('a choice that could not be saved is not undone by the account on the next load', async () => {
    online = false;
    await chooseLang('en', true);
    online = true; applyLang('en');
    followAccountLang('he');
    assert.deepEqual([posts, reloads, storedLang()], [[{ lang: 'en' }], 1, 'en']);
  });
  it('after sign-in the account wins: one reload, never a second', () => {
    followAccountLang('en');
    followAccountLang('en');          // the reload did not help (say the storage is not kept): no loop
    assert.deepEqual([storedLang(), reloads], ['en', 1]);
  });
  it('an account that never chose gets a choice of English, and nothing for plain Hebrew', () => {
    followAccountLang(null);
    assert.deepEqual(posts, []);
    applyLang('en');
    followAccountLang(null);
    assert.deepEqual(posts, [{ lang: 'en' }]);
  });
  it('loading English sets the document, the words and the formats; Hebrew puts them back', async () => {
    const hebrew = setupWords.setupList.title;
    await loadWords('en');
    assert.deepEqual([document.documentElement.lang, document.documentElement.dir], ['en', 'ltr']);
    assert.equal(setupWords.setupList.title, 'Get started: four steps');
    assert.equal(formatDate('2026-09-03T10:00:00Z'), '3 Sep 2026');
    assert.equal(formatRelative('2026-09-03T10:00:00Z', new Date('2026-09-03T12:00:00Z')), '2 hours ago');
    assert.equal(formatNumber(12345), '12,345');
    await loadWords('he');
    assert.deepEqual([document.documentElement.lang, document.documentElement.dir, setupWords.setupList.title], ['he', 'rtl', hebrew]);
    assert.equal(formatDate('2026-09-03T10:00:00Z'), '03/09/2026');
    assert.equal(formatRelative('2026-09-03T10:00:00Z', new Date('2026-09-03T12:00:00Z')), 'לפני שעתיים');
  });
});
