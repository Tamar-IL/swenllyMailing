/**
 * Walks every screen, at desktop and phone size, in Hebrew and English, and fails when something lies over a thing a person
 * can press: it asks the browser what is at the centre of each button, link and field. Menus are opened, a settings change is
 * begun so the save bar is out, and each is asked again.
 *
 *   BASE=http://127.0.0.1:4231 PLAYWRIGHT=/path/to/node_modules/ EMAIL=owner@example.com PASSWORD=... node covered-buttons.e2e.mjs
 *
 * The assistant is answered here, not by the server, so its button is on the screen without a key and without a call outside.
 * SABOTAGE=1 puts the assistant's button back where it floated: the walk must then fail.
 */
import { createRequire } from 'node:module';
import { readFileSync } from 'node:fs';
const { chromium } = createRequire(process.env.PLAYWRIGHT ?? import.meta.url)('playwright');
const { ONLY, BASE = 'http://127.0.0.1:4231', EMAIL = 'owner@example.com', PASSWORD, SABOTAGE } = process.env;
if (!PASSWORD) throw new Error('PASSWORD is needed');

const src = (p) => readFileSync(new URL(`../../src/${p}`, import.meta.url), 'utf8');
const sections = /SETTINGS_SECTIONS = \[([^\]]+)\]/.exec(src('pages/Settings.tsx'))[1].match(/\w+/g);
const PATHS = ['', 'start', ...[...src('app/routes.tsx').matchAll(/\bpath: '([^']+)'/g)].map((m) => m[1]), ...sections.map((s) => `settings/${s}`)];
if (PATHS.length < 30) throw new Error('the list of screens was not read');

const only = ONLY ? new RegExp(ONLY) : null;   // ONLY='settings' for some of the screens
const browser = await chromium.launch();
const faults = new Map(); let asked = 0; let screens = 0;

/** In the page: every pressable thing whose centre belongs to something else. */
const covered = () => {
  const out = []; let n = 0;
  const seen = (el) => { const r = el.getBoundingClientRect(); return r.width > 1 && r.height > 1 && el.checkVisibility({ visibilityProperty: true, opacityProperty: true }) && !el.closest('[inert]'); };
  const name = (el) => `${el.tagName.toLowerCase()}.${String(el.className?.baseVal ?? el.className ?? '').split(' ').join('.')} "${(el.getAttribute('aria-label') ?? el.textContent ?? '').trim().slice(0, 30)}"`;
  const open = [...document.querySelectorAll('[role="dialog"], [role="menu"]')].filter(seen).at(-1);
  for (const el of (open ?? document).querySelectorAll('button, a[href], select, input:not([type="hidden"]), textarea, summary, [role="menuitem"], [role="tab"]')) {
    if (!seen(el) || el.classList.contains('skip-link') || el.closest('.visually-hidden')) continue;
    // Where it is now, when it is on the screen; otherwise where scrolling to it puts it.
    let r = el.getBoundingClientRect();
    const mid = () => [r.left + r.width / 2, r.top + r.height / 2];
    let [x, y] = mid();
    // A line that wraps has an empty middle: its first piece is what gets pressed.
    if (el.tagName === 'A' && el.getClientRects().length > 1) { r = el.getClientRects()[0]; [x, y] = mid(); }
    const inside = () => x >= 0 && y >= 0 && x < innerWidth && y < innerHeight;
    const hit = () => { const at = document.elementFromPoint(x, y); return !at || el.contains(at) || at.contains(el) || at.closest('label')?.contains(el) || (el.labels && [...el.labels].some((l) => l.contains(at))) ? null : at; };
    let over = inside() ? hit() : null;
    if (over || !inside()) {
      // Content passing under a bar that sticks is only covered if it cannot be scrolled out from under it.
      const pinned = (() => { for (let p = el; p; p = p.parentElement) if (['fixed', 'sticky'].includes(getComputedStyle(p).position)) return true; return false; })();
      if (!over || !pinned) {
        el.scrollIntoView({ block: 'center', inline: 'center', behavior: 'instant' });
        r = el.tagName === 'A' ? el.getClientRects()[0] ?? el.getBoundingClientRect() : el.getBoundingClientRect(); [x, y] = mid(); over = inside() ? hit() : null;
      }
    }
    n += 1;
    if (over) out.push(`${name(el)} is under ${name(over)}`);
  }
  // The assistant's button floats over nothing, wherever the page is scrolled to.
  const pill = document.querySelector('.assistant-pill');
  if (pill && seen(pill)) for (const top of [0, document.documentElement.scrollHeight / 2, document.documentElement.scrollHeight]) {
    window.scrollTo({ top, behavior: 'instant' });
    const b = pill.getBoundingClientRect();
    for (const el of document.querySelectorAll('button, a[href], select, input:not([type="hidden"]), textarea, summary')) {
      if (el === pill || !seen(el) || el.classList.contains('skip-link') || el.closest('.visually-hidden')) continue;
      const r = el.getBoundingClientRect(); const [w, h] = [Math.min(r.right, b.right) - Math.max(r.left, b.left), Math.min(r.bottom, b.bottom) - Math.max(r.top, b.top)];
      if (w > 1 && h > 1) out.push(`the assistant's button lies on ${name(el)}`);
    }
  }
  return { out, n };
};

for (const lang of ['he', 'en']) for (const [w, h] of [[1360, 900], [390, 844]]) {
  const ctx = await browser.newContext({ viewport: { width: w, height: h }, locale: lang === 'he' ? 'he-IL' : 'en-US' });
  const page = await ctx.newPage();
  await page.route('**/api/assistant/config', (r) => r.fulfill({ json: { available: true, ownerEnabled: true, providerRetention: 30, messageMaxChars: 2000 } }));
  await page.route('**/api/assistant/conversation', (r) => r.fulfill({ json: { messages: [], runningTurnId: null } }));
  await page.goto(BASE); await page.waitForLoadState('networkidle');
  const ids = await page.evaluate(async ([email, password, uiLang]) => {
    const post = (url, body, csrf) => fetch(url, { method: 'POST', headers: { 'content-type': 'application/json', 'x-swenlly-csrf': csrf }, body: JSON.stringify(body) });
    const signed = await post('/api/auth/login', { email, password }, 'bootstrap'); if (!signed.ok) throw new Error(`sign in: ${signed.status}`);
    await post('/api/account/language', { lang: uiLang }, (await signed.json()).csrfToken);
    localStorage.setItem('swenlly.lang', uiLang);
    const first = async (url, key) => { const r = await fetch(url); if (!r.ok) return null; const b = await r.json(); return (b[key] ?? b.rows ?? b.items ?? [])[0]?.id ?? null; };
    return { subscribers: await first('/api/subscribers', 'subscribers'), broadcasts: await first('/api/campaigns?tab=sent', 'rows'), files: await first('/api/files', 'files'),
      'subscribers/groups': await first('/api/groups', 'groups'), 'broadcasts/templates': await first('/api/templates', 'templates'), automations: await first('/api/automations', 'automations'), 'subscribers/forms': await first('/api/forms', 'forms') };
  }, [EMAIL, PASSWORD, lang]);
  if (SABOTAGE) await page.addInitScript(() => addEventListener('DOMContentLoaded', () => { const f = new CSSStyleSheet(); f.replaceSync('.assistant-pill{position:fixed!important;inset:auto auto 24px 24px!important;z-index:40!important}'); document.adoptedStyleSheets = [...document.adoptedStyleSheets, f]; }));

  const ask = async (where) => {
    const { out, n } = await page.evaluate(covered).catch(async (e) => {
      if (!/context was destroyed/.test(e.message)) throw e;   // the screen went on to another one meanwhile
      await page.waitForLoadState('networkidle'); return page.evaluate(covered);
    }); asked += n;
    for (const o of out) faults.set(o, [...(faults.get(o) ?? []), `${where} ${lang} ${w}`]);
  };
  for (const p of PATHS) {
    const id = p.includes(':') ? ids[p.split('/:')[0]] : null;
    if ((p.includes(':') && !id) || (only && !only.test(p))) continue;
    await page.goto(`${BASE}/${p.replace(/:\w+/, id ?? '')}`);
    await page.waitForLoadState('networkidle'); await page.waitForTimeout(250);
    if (p === 'subscribers' && await page.evaluate(() => document.documentElement.lang) !== lang) throw new Error(`the screen is not in ${lang}`);
    if (p === 'subscribers' && await page.locator('.assistant-pill').count() !== 1) throw new Error('the assistant has no button here, so nothing is being checked');
    screens += 1; await ask(`/${p}`);
    if (p.startsWith('settings/')) {
      const box = page.locator('main input:not([type=checkbox]):not([type=radio]):not([type=file]):not([type=search]):visible, main textarea:visible').first();
      if (await box.count() && await box.isEditable()) { const was = await box.inputValue(); await box.fill(`${was}1`).catch(() => {}); await page.waitForTimeout(150); await ask(`/${p} changed`); await box.fill(was).catch(() => {}); }
    }
    const menus = page.locator('main [aria-haspopup="menu"]:visible');
    const many = await menus.count();
    for (const i of new Set([0, many - 1])) {
      if (i < 0 || i >= many) continue;
      await menus.nth(i).click(); await page.waitForTimeout(100);
      await ask(`/${p} menu`); await page.keyboard.press('Escape');
    }
  }
  await ctx.close();
}
await browser.close();
for (const [what, where] of faults) console.log(`COVERED ${what}\n   ${[...new Set(where)].slice(0, 6).join(', ')}${where.length > 6 ? ` and ${where.length - 6} more` : ''}`);
console.log(`${screens} screens, ${asked} things to press, ${faults.size} covered`);
process.exitCode = faults.size > 0 ? 1 : 0;
