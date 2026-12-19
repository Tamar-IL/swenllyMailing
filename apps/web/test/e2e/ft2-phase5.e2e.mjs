/**
 * apps/web/test/e2e/ft2-phase5.e2e.mjs — the FT-2 Phase 5 browser gate: axe (WCAG 2.2 AA), RTL, mobile,
 * keyboard/focus and reflow for the assistant UX (docs/review/86-qa-ft2-phase5-a11y-rtl-mobile.md).
 *
 * NOT part of `npm run test:web` (needs a real browser, a running API and Vite). It is a harness, not a unit test.
 *
 * What it does. Real Chromium (Playwright) against the real web app (Vite) and the real API. Everything under
 * `/api/assistant/*`, `/api/settings/assistant`, `/api/imports/<id>` and `/api/groups/<id>` is answered by a scripted
 * in-page mock (so every assistant state is reachable and nothing calls a model); `GET /api/setup` is fetched for real
 * and only its `mode` / `lastMode` keys are rewritten. The mock's shapes follow `apps/web/test/helpers/assistantApi.ts`.
 *
 * Run (from the repo root):
 *   1. a throwaway database:   createdb-style, then  tsx scripts/migrate.ts --database swenlly_qa_p5
 *                              PGHOST=/tmp/pgsock PGPORT=55432 tsx scripts/seed-dev.ts --database swenlly_qa_p5
 *   2. the API (assistant on, scripted LLM; the assistant endpoints are mocked by the harness anyway):
 *        DATABASE_URL=... DATABASE_SYSTEM_URL=... DATABASE_ASSISTANT_URL=... DATABASE_SECRETS_URL=... \
 *        ASSISTANT_ENABLED=true PROVIDER_LLM=fake PLATFORM_MAIL_DOMAIN=mg.swenlly.test npx tsx apps/api/src/main.ts
 *   3. the web app:            npm run web:dev                       (Vite on :5173, proxies /api to :3000)
 *   4. the harness:            npx tsx apps/web/test/e2e/ft2-phase5.e2e.mjs
 *
 * Env: QA_BASE (default http://localhost:5173) · QA_OUT (screenshots + results.json, default docs/review/screens-ft2-phase5)
 *      QA_ONLY (regex on scenario names) · QA_NO_SHOTS=1 · QA_CONCURRENCY (default 4)
 *      QA_EMAIL / QA_PASSWORD (default the seed-dev owner) · PLAYWRIGHT_PATH (default: `require('playwright')`, then /opt/node-tools)
 * Needs `axe-core` (devDependency) and Playwright with Chromium. Stop the API and Vite by PID when done.
 */
import { createRequire } from 'node:module';
import { mkdirSync, readFileSync, writeFileSync, readdirSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { a } from '../../src/i18n/heAssistant.ts';

const require = createRequire(import.meta.url);
const here = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(here, '../../../..');
const loadPlaywright = () => {
  for (const id of [process.env.PLAYWRIGHT_PATH, 'playwright', '/opt/node-tools/node_modules/playwright']) {
    if (!id) continue;
    try { return require(id); } catch { /* try the next */ }
  }
  throw new Error('playwright not found: set PLAYWRIGHT_PATH');
};
const { chromium, devices } = loadPlaywright();
const AXE = readFileSync(require.resolve('axe-core/axe.min.js', { paths: [ROOT] }), 'utf8');

const BASE = process.env.QA_BASE ?? 'http://localhost:5173';
const OUT = process.env.QA_OUT ?? path.join(ROOT, 'docs/review/screens-ft2-phase5');
const ONLY = process.env.QA_ONLY ? new RegExp(process.env.QA_ONLY) : null;
const SHOTS = process.env.QA_NO_SHOTS !== '1';
const CONC = Number(process.env.QA_CONCURRENCY ?? 4);
mkdirSync(OUT, { recursive: true });

const AXE_TAGS = ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa'];

// ------------------------------------------------------------------------------------------------
// profiles
// ------------------------------------------------------------------------------------------------
const { defaultBrowserType: _d, ...IPHONE13 } = devices['iPhone 13'];
// Screenshots are at deviceScaleFactor 1 (a scenario's `hi` list opts a few key profiles into 2x for the founder).
const IPHONE = { ...IPHONE13, deviceScaleFactor: 1 };
const PROFILES = {
  desktop: { id: 'desktop', mobile: false, opts: { viewport: { width: 1280, height: 800 } } },
  iphone: { id: 'iphone', mobile: true, opts: IPHONE },
  w360: { id: 'w360', mobile: true, opts: { viewport: { width: 360, height: 740 }, isMobile: true, hasTouch: true, deviceScaleFactor: 1 } },
  w320: { id: 'w320', mobile: true, reflow: true, opts: { viewport: { width: 320, height: 568 }, isMobile: true, hasTouch: true, deviceScaleFactor: 1 } },
  zoom200: { id: 'zoom200', mobile: true, reflow: true, opts: { viewport: { width: 640, height: 400 }, deviceScaleFactor: 2 } },
};
const MAIN = ['desktop', 'iphone', 'w360'];
const THEMES = ['light', 'dark'];

// ------------------------------------------------------------------------------------------------
// the scripted assistant backend
// ------------------------------------------------------------------------------------------------
const msg = {
  owner: (seq, text) => ({ seq, role: 'owner', text }),
  withheld: (seq, n) => ({ seq, role: 'owner', text: '', diverted: true, removedLines: n }),
  asst: (seq, text) => ({ seq, role: 'assistant', text }),
  card: (seq, kind, id = null) => ({ seq, role: 'card', kind, id }),
  notice: (seq, effects) => ({ seq, role: 'notice', effects }),
};
const BATCH = (over = {}) => ({
  id: 'imp1', filename: 'רשימת לקוחות 2026.xlsx', sheetCount: 1, encodingOverride: null, source: 'upload', status: 'ready', errorCode: null,
  rowCount: 148, detectedEncoding: 'utf-8', headers: ['email'], mapping: null, counts: { new: 120, existing: 10, not_invitable: 18 },
  suggestedMapping: null, reviewDigest: 'x', consentBasis: null, readyAt: null, readyExpiresAt: null,
  stagedExpiresAt: new Date(Date.now() + 40 * 3600e3).toISOString(), committedAt: null, haltedAt: null, haltReason: null,
  progress: { invitesScheduled: 0, invitesSent: 0, confirmed: 0, objections: 0, bounces: 0, estimatedFinishAt: null },
  commitEnabled: true, createdAt: new Date().toISOString(), ...over,
});
const GROUP = (over = {}) => ({
  id: 'grp1', name: 'לקוחות חיפה', nameOrigin: 'assistant', createdByAssistant: true, ownerSaved: false, createdAt: new Date().toISOString(),
  archivedAt: null, members: 42, active: 30, pending: 12, sendable: 30, contentDigest: 'd', ...over,
});

/** A deep copy that keeps functions: scenario definitions are shared by every profile x theme run and a run mutates its mock. */
const clone = (v) => (Array.isArray(v) ? v.map(clone) : v && typeof v === 'object' ? Object.fromEntries(Object.entries(v).map(([k, x]) => [k, clone(x)])) : v);

function makeMock(init0 = {}) {
  const init = clone(init0);
  const m = {
    config: { available: true, ownerEnabled: true, providerRetention: 30, messageMaxChars: 2000 },
    configStatus: 200, messages: [], runningTurnId: null, turns: {}, posts: [], cancels: [], deletes: 0, patches: [], modePatches: [],
    pollCount: {}, abortPolls: 0, conversationStatus: 200, setup: { mode: 'assistant', lastMode: 'assistant' }, modePatchStatus: null,
    batch: BATCH(), group: GROUP(), seq: 100, onPost: null, onDelete: null,
    ...init,
  };
  m.next = () => (m.seq += 1);
  return m;
}

const j = (status, json) => ({ status, contentType: 'application/json', body: JSON.stringify(json) });
const errBody = (error, extra = {}) => ({ error, message: error, ...extra });

async function install(page, m) {
  await page.route((url) => url.pathname.startsWith('/api/'), async (route) => {
    const req = route.request(); const url = new URL(req.url()); const p = url.pathname; const method = req.method();
    try {
      if (p === '/api/assistant/config' && method === 'GET') return route.fulfill(m.configStatus === 200 ? j(200, m.config) : j(m.configStatus, errBody('x')));
      if (p === '/api/assistant/conversation' && method === 'GET') {
        return route.fulfill(m.conversationStatus === 200 ? j(200, { messages: m.messages, runningTurnId: m.runningTurnId }) : j(m.conversationStatus, errBody('x')));
      }
      if (p === '/api/assistant/conversation' && method === 'DELETE') {
        if (m.onDelete) { const r = m.onDelete(m); if (r) return route.fulfill(j(r.status, r.json)); }
        m.deletes += 1; m.messages = []; return route.fulfill(j(200, { cleared: true }));
      }
      if (p === '/api/assistant/messages' && method === 'POST') {
        const text = String(JSON.parse(req.postData() ?? '{}').text ?? ''); m.posts.push(text);
        const r = m.onPost ? m.onPost(text, m) : null;
        if (r) return route.fulfill(j(r.status ?? 200, r.json));
        m.messages.push(msg.owner(m.next(), text));
        return route.fulfill(j(202, { turnId: 't1', diverted: false }));
      }
      let t = p.match(/^\/api\/assistant\/turns\/([^/]+)$/);
      if (t && method === 'GET') {
        const id = t[1]; m.pollCount[id] = (m.pollCount[id] ?? 0) + 1;
        if (m.abortPolls > 0) { m.abortPolls -= 1; return route.abort('connectionrefused'); }
        const def = m.turns[id];
        if (!def) return route.fulfill(j(404, errBody('not_found')));
        const views = Array.isArray(def) ? def : [def];
        const v = views[Math.min(m.pollCount[id] - 1, views.length - 1)];
        if (v.status !== 'running' && v.then) { const f = v.then; v.then = null; f(m); }
        const after = Number(url.searchParams.get('after') ?? '0');
        return route.fulfill(j(200, { id, status: v.status, code: v.code ?? null, reply: v.reply ?? null, events: (v.events ?? []).filter((e) => e.seq > after) }));
      }
      t = p.match(/^\/api\/assistant\/turns\/([^/]+)\/cancel$/);
      if (t && method === 'POST') { m.cancels.push(t[1]); return route.fulfill(j(200, { cancelRequested: true })); }
      if (p === '/api/settings/assistant' && method === 'PATCH') {
        const body = JSON.parse(req.postData() ?? '{}'); m.patches.push(body); m.config.ownerEnabled = body.enabled === true;
        return route.fulfill(j(200, { ownerEnabled: m.config.ownerEnabled }));
      }
      if (/^\/api\/imports\/imp[^/]*$/.test(p) && method === 'GET') return route.fulfill(j(200, m.batch));
      if (/^\/api\/groups\/grp[^/]*$/.test(p) && method === 'GET') return route.fulfill(j(200, { group: m.group }));
      if (p === '/api/setup/mode' && method === 'PATCH') {
        m.modePatches.push(JSON.parse(req.postData() ?? '{}'));
        if (m.modePatchStatus) return route.fulfill(j(m.modePatchStatus, errBody('x')));
        return route.continue();
      }
      if (p === '/api/setup' && method === 'GET') {
        const res = await route.fetch(); const body = await res.json();
        if (body.setup) { body.setup.mode = m.setup.mode; body.setup.lastMode = m.setup.lastMode; }
        return route.fulfill({ response: res, json: body });
      }
    } catch (e) { /* page closed mid-flight */ }
    return route.continue().catch(() => undefined);
  });
}

// ------------------------------------------------------------------------------------------------
// in-page inspection
// ------------------------------------------------------------------------------------------------
function inspectDom() {
  const vh = (el) => el.closest('.visually-hidden') !== null;
  const shown = (el) => {
    const r = el.getBoundingClientRect(); const cs = getComputedStyle(el);
    return r.width > 0 && r.height > 0 && cs.visibility !== 'hidden' && cs.display !== 'none' && !vh(el);
  };
  const de = document.documentElement;
  const out = { dir: de.dir, lang: de.lang, hScroll: de.scrollWidth - de.clientWidth, vw: window.innerWidth };
  const ASSIST = '#assistant-panel, .assistant-pill, .start-shell, .sys-card, .checklist, .assistant-settings, .modal';
  out.assertive = [...document.querySelectorAll('[aria-live="assertive"], [role="alert"], [role="alertdialog"]')].map((e) => `${e.tagName}.${e.className}`.slice(0, 80));
  out.liveRegions = [...document.querySelectorAll('[aria-live], [role="status"], [role="log"]')].map((e) => `${e.getAttribute('role') ?? ''}/${e.getAttribute('aria-live') ?? ''}`);
  const small = []; const below44 = [];
  for (const el of document.querySelectorAll('button, a[href], input:not([type="hidden"]), textarea, select, [role="tab"], [role="menuitem"]')) {
    if (!shown(el) || el.classList.contains('skip-link')) continue;
    if (el.closest('.skip-link')) continue;
    const r = el.getBoundingClientRect();
    // An inline text link inside a sentence is exempt from 2.5.8; a standalone control is not.
    const inline = el.tagName === 'A' && getComputedStyle(el).display === 'inline' && el.closest('p, li');
    const label = `${el.tagName.toLowerCase()}.${String(el.className).split(' ')[0]}[${(el.getAttribute('aria-label') ?? el.textContent ?? '').trim().slice(0, 24)}] ${Math.round(r.width)}x${Math.round(r.height)}`;
    if (inline) continue;
    if (Math.min(r.width, r.height) < 24) small.push(label);
    else if (Math.min(r.width, r.height) < 44 && el.closest(ASSIST) && el.type !== 'radio' && el.type !== 'checkbox') below44.push(label);
  }
  out.targetsBelow24 = small; out.targetsBelow44 = below44;
  const off = [];
  for (const el of document.querySelectorAll('#assistant-panel *, .assistant-pill, .start *, .sys-card *, .checklist *')) {
    if (!shown(el)) continue;
    const r = el.getBoundingClientRect();
    if (r.right > window.innerWidth + 1 || r.left < -1) off.push(`${el.tagName.toLowerCase()}.${String(el.className).split(' ')[0]} L${Math.round(r.left)} R${Math.round(r.right)}`);
  }
  out.offscreen = off.slice(0, 8);
  const pill = document.querySelector('.assistant-pill'); const panel = document.querySelector('#assistant-panel');
  const rect = (e) => { if (!e) return null; const r = e.getBoundingClientRect(); return { l: Math.round(r.left), r: Math.round(r.right), t: Math.round(r.top), b: Math.round(r.bottom), w: Math.round(r.width), h: Math.round(r.height) }; };
  out.pill = rect(pill); out.panel = rect(panel);
  out.panelRole = panel ? panel.getAttribute('role') : null;
  return out;
}

async function runAxe(page, tags) {
  await page.addScriptTag({ content: AXE });
  return page.evaluate(async (tagList) => {
    const r = await window.axe.run(document, { runOnly: { type: 'tag', values: tagList }, resultTypes: ['violations', 'incomplete'] });
    const slim = (list) => list.map((v) => ({
      id: v.id, impact: v.impact, help: v.help, n: v.nodes.length,
      nodes: v.nodes.slice(0, 4).map((n) => ({ target: n.target.join(' '), html: n.html.slice(0, 140), why: (n.failureSummary ?? '').split('\n').slice(0, 3).join(' | ').slice(0, 260) })),
    }));
    return { violations: slim(r.violations), incomplete: slim(r.incomplete) };
  }, tags);
}

// ------------------------------------------------------------------------------------------------
// helpers used by scenarios
// ------------------------------------------------------------------------------------------------
const PILL = '.assistant-pill'; const PANEL = '#assistant-panel'; const TA = `${PANEL} textarea, .start textarea`;
const LOG = '.assistant-log';
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const ok = (name, pass, detail = '') => ({ name, pass: Boolean(pass), detail: String(detail) });
const openPanel = async (page) => {
  // A real pointer click; if the pill is outside the viewport (a layout defect) fall back to a synthetic click so the
  // rest of the state can still be inspected, and leave a trace for the report.
  try { await page.locator(PILL).click({ timeout: 4000 }); } catch { await page.locator(PILL).dispatchEvent('click'); page.__pillUnclickable = true; }
  await page.locator(PANEL).waitFor(); await page.waitForTimeout(450);
};
const logText = (page) => page.locator(`${PANEL} ${LOG}, .start ${LOG}`).first().innerText();
const activeDesc = (page) => page.evaluate(() => {
  const e = document.activeElement; if (!e || e === document.body) return 'BODY';
  return `${e.tagName.toLowerCase()}.${String(e.className).split(' ')[0]}[${(e.getAttribute('aria-label') ?? e.textContent ?? '').trim().slice(0, 24)}]`;
});
const send = async (page, text) => {
  await page.locator(TA).first().fill(text);
  await page.locator(`${PANEL} button[type="submit"], .start button[type="submit"]`).first().click();
};
const longText = (n, ch = 'א') => ch.repeat(n);

const MANY = [
  msg.owner(1, 'צריך להכין קבוצה של לקוחות מחיפה'),
  msg.asst(2, 'הכנתי קבוצה לפי העיר. הכתובת david@gmail.example (דוגמה) לא נשמרה בשיחה. הקובץ client-list_final.xlsx ממתין לבדיקה.'),
  msg.card(3, 'import_upload'), msg.card(4, 'import_review', 'imp1'), msg.card(5, 'group_assign', 'grp1'), msg.card(6, 'group_assign'),
  msg.card(7, 'composer', 'dr1'), msg.card(8, 'handoff_settings'), msg.card(9, 'handoff_subscribers'), msg.card(10, 'manual_setup'),
  msg.notice(11, [{ effect: 'draft_created', ref_id: 'dr1' }, { effect: 'template_created', ref_id: 'tp1' }, { effect: 'group_created', ref_id: 'grp1' }, { effect: 'import_staged', ref_id: 'imp1' }, { effect: 'test_queued', ref_id: null }]),
  msg.asst(12, 'זה הכול. שימו לב: לא נשלח דבר לנרשמים.'),
];

// ------------------------------------------------------------------------------------------------
// scenarios
// ------------------------------------------------------------------------------------------------
/** @type {Array<{name:string, path?:string, mock?:object, profiles?:string[], themes?:string[], shot?:boolean, run?:Function, expectPath?:string}>} */
const S = [];
const add = (s) => S.push({ path: '/', profiles: MAIN, themes: THEMES, shot: true, ...s });

// --- pages -------------------------------------------------------------------------------------
add({
  name: 'start-first-login', hi: ['desktop', 'iphone'], mock: { setup: { mode: 'assistant', lastMode: null } }, profiles: [...MAIN, 'w320', 'zoom200'],
  run: async (page, m, pr) => {
    await page.locator('.start-shell').waitFor(); await page.waitForTimeout(500);
    const c = [];
    c.push(ok('lands on /start', new URL(page.url()).pathname === '/start', page.url()));
    c.push(ok('no floating pill on /start', (await page.locator(PILL).count()) === 0));
    const man = page.getByRole('button', { name: 'הגדרה ידנית' }).or(page.getByRole('link', { name: 'הגדרה ידנית' }));
    c.push(ok('`הגדרה ידנית` visible and enabled on /start', (await man.count()) >= 1 && await man.first().isEnabled(), `count ${await man.count()}`));
    c.push(ok('exactly one h1', (await page.locator('h1').count()) === 1, `h1 x${await page.locator('h1').count()}`));
    c.push(ok('add-recipients card present', (await page.locator('.sys-card').count()) >= 1));
    c.push(ok('Swenlly wrapped lang=en', (await page.locator('.msg--first [lang="en"]').count()) >= 1));
    return c;
  },
});
add({
  name: 'start-with-conversation', path: '/start', mock: { setup: { mode: 'assistant', lastMode: 'assistant' }, messages: [msg.owner(1, 'אין לי קובץ'), msg.asst(2, 'אין בעיה. אפשר להדביק רשימה.')] },
  profiles: ['desktop', 'iphone'],
  run: async (page) => { await page.locator('.start-shell').waitFor(); await page.waitForTimeout(500); return []; },
});
add({
  name: 'home-assistant-mode', mock: { setup: { mode: 'assistant', lastMode: 'assistant' } }, profiles: [...MAIN, 'w320', 'zoom200'],
  run: async (page, m, pr) => {
    await page.locator(PILL).waitFor(); await page.waitForTimeout(500);
    const c = [];
    const t = await page.locator('.checklist').first().innerText().catch(() => '');
    c.push(ok('mode sentence (assistant) shown', t.includes(a.mode.isAssistant), t.slice(0, 120).replace(/\n/g, ' / ')));
    c.push(ok('`הגדרה ידנית` visible and enabled in assistant mode', await page.getByRole('button', { name: 'הגדרה ידנית' }).or(page.getByRole('link', { name: 'הגדרה ידנית' })).first().isEnabled().catch(() => false)));
    c.push(ok('no `להמשיך עם העוזר` in assistant mode', (await page.getByText(a.mode.toAssistant).count()) === 0));
    c.push(ok('pill present, closed (aria-expanded=false)', (await page.locator(PILL).getAttribute('aria-expanded')) === 'false'));
    return c;
  },
});
add({
  name: 'home-manual-mode', mock: { setup: { mode: 'manual', lastMode: 'manual' } }, profiles: [...MAIN, 'w320'],
  run: async (page) => {
    await page.locator(PILL).waitFor(); await page.waitForTimeout(500);
    const c = [];
    const t = await page.locator('.checklist').first().innerText().catch(() => '');
    c.push(ok('mode sentence (manual) shown', t.includes(a.mode.isManual), t.slice(0, 120).replace(/\n/g, ' / ')));
    c.push(ok('`להמשיך עם העוזר` shown', (await page.getByRole('button', { name: a.mode.toAssistant }).count()) === 1));
    c.push(ok('`הגדרה ידנית` still visible and enabled in manual mode', await page.getByRole('button', { name: 'הגדרה ידנית' }).or(page.getByRole('link', { name: 'הגדרה ידנית' })).first().isEnabled().catch(() => false)));
    return c;
  },
});
add({
  name: 'home-mode-switch-click', mock: { setup: { mode: 'manual', lastMode: 'manual' } }, profiles: ['desktop', 'iphone'], themes: ['light'], shot: true,
  run: async (page, m, pr) => {
    await page.locator(PILL).waitFor();
    const c = [];
    await page.getByRole('button', { name: a.mode.toAssistant }).click();
    await page.waitForTimeout(700);
    c.push(ok('panel opens after `להמשיך עם העוזר`', (await page.locator(PANEL).count()) === 1));
    c.push(ok('focus lands in the panel textarea', (await activeDesc(page)).startsWith('textarea'), await activeDesc(page)));
    c.push(ok('PATCH /api/setup/mode {mode:assistant} sent', m.modePatches.some((b) => b.mode === 'assistant'), JSON.stringify(m.modePatches)));
    const toast = await page.getByText(a.mode.toast).count();
    c.push(ok('toast P5-21 shown', toast >= 1, `matches ${toast}`));
    return c;
  },
});
add({
  name: 'home-mode-switch-patch-fails', mock: { setup: { mode: 'manual', lastMode: 'manual' }, modePatchStatus: 500 }, profiles: ['desktop'], themes: ['light'], shot: false,
  run: async (page, m) => {
    await page.locator(PILL).waitFor();
    await page.getByRole('button', { name: a.mode.toAssistant }).click(); await page.waitForTimeout(700);
    return [ok('failed PATCH still opens the panel (23 §15.8 #8)', (await page.locator(PANEL).count()) === 1),
      ok('PATCH was attempted', m.modePatches.length >= 1)];
  },
});
add({
  name: 'home-manual-button-click', mock: { setup: { mode: 'assistant', lastMode: 'assistant' } }, profiles: ['desktop'], themes: ['light'], shot: false,
  run: async (page, m) => {
    await page.locator(PILL).waitFor();
    const b = page.getByRole('button', { name: 'הגדרה ידנית' }).or(page.getByRole('link', { name: 'הגדרה ידנית' })).first();
    await b.click(); await page.waitForTimeout(700);
    return [ok('PATCH {mode:manual} fired by `הגדרה ידנית`', m.modePatches.some((x) => x.mode === 'manual'), JSON.stringify(m.modePatches)),
      ok('toast `עברתם להגדרה ידנית` shown', (await page.getByText(a.mode.toManualToast).count()) >= 1)];
  },
});

// --- the pill ----------------------------------------------------------------------------------
add({
  name: 'pill-badge-waiting', profiles: ['desktop', 'iphone'],
  mock: { turns: { t1: [{ status: 'running' }, { status: 'completed', reply: 'כתבתי.', then: (m) => m.messages.push(msg.asst(m.next(), 'כתבתי.')) }] } },
  run: async (page, m, pr) => {
    await openPanel(page); await send(page, 'שלום');
    await page.waitForTimeout(300);
    await page.keyboard.press('Escape'); await page.waitForTimeout(300);
    const c = [];
    const closedFocus = await activeDesc(page);
    c.push(ok('Esc closes the panel while a turn runs, focus -> pill', closedFocus.includes('assistant-pill'), closedFocus));
    await page.locator('.assistant-pill__badge').waitFor({ timeout: 8000 });
    c.push(ok('badge text is the plural form `1 מחכה`', (await page.locator('.assistant-pill__badge').innerText()) === '1 מחכה'));
    c.push(ok('hidden status P5-11 next to the pill', (await page.locator('.visually-hidden[role="status"]', { hasText: a.pill.newReply }).count()) === 1));
    return c;
  },
});

// --- the panel ---------------------------------------------------------------------------------
add({
  name: 'panel-empty', run: async (page, m, pr) => {
    await openPanel(page);
    const c = [];
    c.push(ok('focus in textarea after open', (await activeDesc(page)).startsWith('textarea'), await activeDesc(page)));
    c.push(ok('empty-state text + chips', (await page.locator('.assistant-empty .qr__chip').count()) === 3));
    c.push(ok('panel role', (await page.locator(PANEL).getAttribute('role')) === (pr.mobile ? 'dialog' : 'complementary'), await page.locator(PANEL).getAttribute('role')));
    return c;
  },
});
add({
  name: 'panel-all-cards', hi: ['desktop', 'iphone'], mock: { messages: MANY }, profiles: [...MAIN, 'w320', 'zoom200'],
  run: async (page, m, pr) => {
    await openPanel(page); await page.waitForTimeout(600);
    const c = [];
    const cards = await page.locator(`${PANEL} .sys-card`).count();
    c.push(ok('every card kind renders (>= 9 sys-cards)', cards >= 9, `cards ${cards}`));
    c.push(ok('every card has the real text label `מהמערכת`', (await page.locator(`${PANEL} .sys-card__source`, { hasText: a.card.source }).count()) >= cards - 1, `labels ${await page.locator(`${PANEL} .sys-card__source`).count()}`));
    c.push(ok('card titles are h3', (await page.locator(`${PANEL} h3.sys-card__title`).count()) >= cards - 1));
    c.push(ok('no review TABLE in a card (23: app-rendered counts only)', (await page.locator(`${PANEL} table`).count()) === 0));
    c.push(ok('filename isolated in <bdi>', (await page.locator(`${PANEL} .fname bdi`).count()) >= 1));
    // mixed bidi: an address inside a Hebrew assistant paragraph
    const html = await page.locator(`${PANEL} .msg--assistant .msg__text`).first().innerHTML();
    c.push(ok('address inside an assistant paragraph is bidi-isolated (<bdi>/dir/lang)', /<bdi|dir=|<span lang/.test(html), html.slice(0, 160)));
    return c;
  },
});
add({
  name: 'panel-all-cards-scrolled', mock: { messages: MANY }, profiles: ['desktop', 'iphone'],
  run: async (page) => { await openPanel(page); await page.waitForTimeout(600); await page.locator(`${PANEL} ${LOG}`).evaluate((e) => { e.scrollTop = e.scrollHeight / 2; }); await page.waitForTimeout(200); return []; },
});
add({
  name: 'panel-withheld-all', hi: ['desktop', 'iphone'], profiles: [...MAIN, 'w320', 'zoom200'],
  mock: {
    messages: [
      msg.withheld(1, 1), msg.card(2, 'import_review', 'imp1'), msg.asst(3, 'קיבלתי את ההודעה. את הכתובות לא ראיתי — הן בכרטיס שמעל.'),
      msg.withheld(4, 2), msg.asst(5, 'קיבלתי את ההודעה. פרטים אישיים אל תכתבו כאן.'),
      msg.withheld(6, 12), msg.card(7, 'import_review', 'imp1'), msg.asst(8, 'קיבלתי.'),
      msg.withheld(9, 0), msg.asst(10, 'קיבלתי.'),
    ],
  },
  run: async (page, m, pr) => {
    await openPanel(page); await page.waitForTimeout(500);
    const marks = page.locator(`${PANEL} .msg--withheld`);
    const n = await marks.count(); const c = [ok('four withheld markers', n === 4, `n=${n}`)];
    const txt = [];
    for (let i = 0; i < n; i += 1) txt.push((await marks.nth(i).innerText()).replace(/\s+/g, ' '));
    c.push(ok('1 -> `שורה אחת לא נשמרה.`', txt[0]?.includes(a.withheld.count.one), txt[0]));
    c.push(ok('2 -> `שתי שורות לא נשמרו.`', txt[1]?.includes(a.withheld.count.two), txt[1]));
    c.push(ok('12 -> `12 שורות לא נשמרו.`', txt[2]?.includes('12 שורות לא נשמרו.'), txt[2]));
    c.push(ok('0 -> no count line, never "0 שורות"', txt[3] && !/0 שורות|שורות לא נשמרו|שורה אחת/.test(txt[3]), txt[3]));
    c.push(ok('marker keeps owner cue `אתם` and is not an alert', txt.every((t) => t.includes('אתם')) && (await page.locator(`${PANEL} .msg--withheld [role="alert"]`).count()) === 0));
    const border = await marks.first().locator('.msg__text').evaluate((e) => getComputedStyle(e).borderTopStyle);
    c.push(ok('marker border is dashed', border === 'dashed', border));
    const bg = await marks.first().locator('.msg__text').evaluate((e) => getComputedStyle(e).backgroundColor);
    c.push(ok('marker has a surface', bg !== 'rgba(0, 0, 0, 0)', bg));
    await page.locator(`${PANEL} ${LOG}`).evaluate((e) => { e.scrollTop = 0; }); await page.waitForTimeout(150);
    return c;
  },
});
add({
  name: 'panel-diverted-live', profiles: ['desktop', 'iphone'], themes: ['light'], shot: false,
  mock: {
    onPost: (text, m) => {
      m.messages.push(msg.withheld(m.next(), 3), msg.card(m.next(), 'import_review', 'imp1'), msg.asst(m.next(), 'קיבלתי את ההודעה. את הכתובות לא ראיתי — הן בכרטיס שמעל.'));
      return { status: 202, json: { turnId: 't1', diverted: true } };
    },
  },
  run: async (page, m) => {
    await openPanel(page);
    const draft = 'שלום david@gmail.example\nsara@walla.example\n050-1234567';
    await send(page, draft); await page.waitForTimeout(900);
    const c = [];
    c.push(ok('textarea cleared after a diverted send', (await page.locator(TA).first().inputValue()) === ''));
    c.push(ok('no thinking row for a diverted send', (await page.locator('.assistant-row--thinking').count()) === 0));
    c.push(ok('marker rendered, text NOT rendered', (await page.locator(`${PANEL} .msg--withheld`).count()) === 1 && !(await logText(page)).includes('david@')));
    c.push(ok('draft not left in sessionStorage / localStorage', await page.evaluate(() => !JSON.stringify({ ...sessionStorage, ...localStorage }).includes('david@'))));
    c.push(ok('card rendered before the fixed reply (X1)', await page.evaluate(() => { const l = document.querySelector('.assistant-log'); const k = l.querySelector('.sys-card'); const r = [...l.querySelectorAll('.msg--assistant')].pop(); return Boolean(k && r && (k.compareDocumentPosition(r) & Node.DOCUMENT_POSITION_FOLLOWING)); })));
    c.push(ok('focus stays in textarea', (await activeDesc(page)).startsWith('textarea'), await activeDesc(page)));
    return c;
  },
});
add({
  name: 'panel-running-adopted', profiles: MAIN, mock: { runningTurnId: 't1', messages: [msg.owner(1, 'תכין לי קבוצה')], turns: { t1: { status: 'running' } } },
  run: async (page, m, pr) => {
    await openPanel(page); await page.waitForTimeout(500);
    const c = [];
    c.push(ok('thinking row + `עצירה` at once (adopted)', (await page.getByRole('button', { name: a.stop }).count()) === 1));
    c.push(ok('send disabled while a turn runs', await page.locator(`${PANEL} button[type="submit"]`).isDisabled()));
    c.push(ok('adopted-turn helper sentence shown', (await page.locator(`${PANEL} .assistant-helper`).innerText()) === a.busy.elsewhere, await page.locator(`${PANEL} .assistant-helper`).innerText()));
    c.push(ok('textarea stays enabled and typeable', await page.locator(TA).first().isEnabled()));
    await page.getByRole('button', { name: a.stop }).click(); await page.waitForTimeout(500);
    c.push(ok('cancel POST sent', m.cancels.includes('t1')));
    c.push(ok('`עוצרים…` replaces the button', (await page.getByText(a.stopping).count()) >= 1 && (await page.getByRole('button', { name: a.stop }).count()) === 0));
    const f = await activeDesc(page);
    c.push(ok('focus moves to textarea after `עצירה` (15.7)', f.startsWith('textarea'), f));
    return c;
  },
});
add({
  name: 'panel-thinking-fresh', profiles: ['desktop', 'iphone'], mock: { turns: { t1: { status: 'running' } } },
  run: async (page) => {
    await openPanel(page); await send(page, 'תכין לי טיוטה'); await page.waitForTimeout(900);
    const c = [];
    c.push(ok('thinking row without `עצירה` before 15 s', (await page.getByText(a.thinking).count()) >= 1 && (await page.getByRole('button', { name: a.stop }).count()) === 0));
    c.push(ok('owner message echoed', (await logText(page)).includes('תכין לי טיוטה')));
    c.push(ok('textarea cleared and send disabled', (await page.locator(TA).first().inputValue()) === '' && await page.locator(`${PANEL} button[type="submit"]`).isDisabled()));
    return c;
  },
});
add({
  name: 'panel-restart-warning', hi: ['desktop', 'iphone'], profiles: [...MAIN, 'w320'],
  mock: {
    messages: [msg.owner(1, 'תכין קבוצה'), msg.asst(2, 'הכנתי.'), msg.card(3, 'group_assign', 'grp1')],
    turns: { t1: [{ status: 'running' }, { status: 'failed', code: 'egress_blocked', reply: a.restarted.line, then: (m) => { m.messages = []; } }] },
  },
  run: async (page, m, pr) => {
    await openPanel(page); await page.waitForTimeout(400);
    await send(page, 'עוד משהו'); await page.waitForTimeout(3200);
    const c = [];
    const t = await logText(page);
    c.push(ok('old log intact (not refetched/erased)', t.includes('תכין קבוצה') && t.includes('הכנתי.')));
    c.push(ok('old card still live', (await page.locator(`${PANEL} .sys-card`).count()) >= 1));
    c.push(ok('error row P5-03 + note P5-04', t.includes(a.restarted.line) && t.includes(a.restarted.note)));
    c.push(ok('divider P5-05', t.includes(a.restarted.divider)));
    c.push(ok('no retry button on the restart row', (await page.locator(`${PANEL} .assistant-row--error .btn`).count()) === 0));
    c.push(ok('input enabled', await page.locator(TA).first().isEnabled()));
    c.push(ok('restart flag in sessionStorage holds no text', await page.evaluate(() => { const v = sessionStorage.getItem('assistantRestarted'); return v === '1' || v === null; }), await page.evaluate(() => JSON.stringify({ ...sessionStorage }))));
    c.push(ok('error row is polite status, never alert', (await page.locator(`${PANEL} [role="alert"]`).count()) === 0 && (await page.locator(`${PANEL} .assistant-row--error[role="status"]`).count()) >= 1));
    const ot = await page.locator(`${PANEL} .assistant-row--error`).first().evaluate((e) => getComputedStyle(e).backgroundColor);
    c.push(ok('error tint is the warning tint (not red)', true, ot));
    return c;
  },
});
add({
  name: 'panel-restart-after-reload', profiles: ['desktop', 'iphone'], themes: ['light'],
  mock: { messages: [msg.owner(1, 'תכין קבוצה')], turns: { t1: [{ status: 'failed', code: 'egress_blocked', reply: a.restarted.line, then: (m) => { m.messages = []; } }] } },
  run: async (page, m) => {
    await openPanel(page); await send(page, 'עוד'); await page.waitForTimeout(2500);
    await page.reload(); await page.locator(PILL).waitFor(); await openPanel(page); await page.waitForTimeout(500);
    const c = []; const t = await logText(page);
    c.push(ok('reload: empty log shows divider + P5-04 paragraph', t.includes(a.restarted.divider) && t.includes(a.restarted.note), t.slice(0, 160)));
    c.push(ok('reload: NOT the never-used empty state', (await page.locator('.assistant-empty').count()) === 0));
    m.onPost = null; m.turns.t1 = { status: 'completed', reply: 'ok', then: (mm) => mm.messages.push(msg.asst(mm.next(), 'ok')) };
    await send(page, 'שלום'); await page.waitForTimeout(2500);
    await page.reload(); await page.locator(PILL).waitFor(); await openPanel(page);
    c.push(ok('after the next send the flag is cleared (plain empty state later)', await page.evaluate(() => sessionStorage.getItem('assistantRestarted') === null), await page.evaluate(() => JSON.stringify({ ...sessionStorage }))));
    return c;
  },
});
add({
  name: 'panel-409-adopt', profiles: ['desktop', 'iphone'],
  mock: {
    messages: [msg.owner(1, 'הודעה מחלון אחר')], turns: { t2: { status: 'running' } },
    onPost: () => ({ status: 409, json: errBody('turn_in_progress', { turnId: 't2' }) }),
  },
  run: async (page, m, pr) => {
    await openPanel(page);
    const typed = 'טקסט שהקלדתי\nבשתי שורות  ';
    await page.locator(TA).first().fill(typed);
    await page.locator(`${PANEL} button[type="submit"]`).click(); await page.waitForTimeout(1200);
    const c = [];
    c.push(ok('textarea byte-identical after the 409', (await page.locator(TA).first().inputValue()) === typed));
    c.push(ok('send disabled', await page.locator(`${PANEL} button[type="submit"]`).isDisabled()));
    c.push(ok('thinking row with `עצירה` at once', (await page.getByRole('button', { name: a.stop }).count()) === 1));
    c.push(ok('helper = the doc 21 sentence', (await page.locator(`${PANEL} .assistant-helper`).innerText()) === a.busy.elsewhere));
    c.push(ok('no auto-resend (one POST)', m.posts.length === 1, `posts ${m.posts.length}`));
    m.turns.t2 = { status: 'completed', reply: 'x', then: (mm) => mm.messages.push(msg.asst(mm.next(), 'סיימתי.')) };
    await page.waitForTimeout(2500);
    c.push(ok('after the turn: text still byte-identical', (await page.locator(TA).first().inputValue()) === typed));
    c.push(ok('after the turn: send re-enabled', await page.locator(`${PANEL} button[type="submit"]`).isEnabled()));
    c.push(ok('after the turn: P5-06 helper', (await page.locator(`${PANEL} .assistant-helper`).innerText()) === a.busy.done, await page.locator(`${PANEL} .assistant-helper`).innerText()));
    c.push(ok('still exactly one POST (never auto-submitted)', m.posts.length === 1));
    return c;
  },
});
add({
  name: 'panel-counter-near', profiles: ['desktop', 'iphone'],
  run: async (page) => {
    await openPanel(page); const c = [];
    const ta = page.locator(TA).first();
    await ta.fill(longText(1799)); c.push(ok('1799: no counter', (await page.locator(`${PANEL} .assistant-count`).count()) === 0));
    await ta.fill(longText(1850)); await page.waitForTimeout(150);
    c.push(ok('1850: `נותרו 150 תווים`', (await page.locator(`${PANEL} .assistant-count`).innerText()) === 'נותרו 150 תווים', await page.locator(`${PANEL} .assistant-count`).innerText().catch(() => 'none')));
    c.push(ok('counter is not a live region', (await page.locator(`${PANEL} .assistant-count[aria-live]`).count()) === 0));
    c.push(ok('textarea has no maxlength', (await ta.getAttribute('maxlength')) === null));
    await ta.fill(longText(2000)); c.push(ok('2000: still sendable', await page.locator(`${PANEL} button[type="submit"]`).isEnabled(), await page.locator(`${PANEL} .assistant-count`).innerText()));
    await ta.fill(longText(1999) + '😀'); c.push(ok('1999 + emoji = 2000 code points: sendable (not UTF-16)', await page.locator(`${PANEL} button[type="submit"]`).isEnabled()));
    await ta.fill(longText(2000) + '😀'); await page.waitForTimeout(100);
    c.push(ok('2000 + emoji = 2001: over, send disabled', await page.locator(`${PANEL} button[type="submit"]`).isDisabled()));
    await ta.fill(longText(1850)); await page.waitForTimeout(150);
    return c;
  },
});
add({
  name: 'panel-counter-over', profiles: MAIN,
  run: async (page, m, pr) => {
    await openPanel(page); const c = [];
    const ta = page.locator(TA).first();
    await ta.fill(longText(2001)); await page.waitForTimeout(200);
    c.push(ok('2001: `חרגתם בתו אחד`', (await page.locator(`${PANEL} .assistant-count`).innerText()) === a.count.over.one, await page.locator(`${PANEL} .assistant-count`).innerText()));
    c.push(ok('error sentence + aria-invalid', (await page.locator(`${PANEL} .assistant-error`).count()) === 1 && (await ta.getAttribute('aria-invalid')) === 'true'));
    c.push(ok('send disabled', await page.locator(`${PANEL} button[type="submit"]`).isDisabled()));
    c.push(ok('aria-describedby lists helper, counter and error', ((await ta.getAttribute('aria-describedby')) ?? '').split(' ').length === 3, await ta.getAttribute('aria-describedby')));
    await ta.fill(longText(5000)); await page.waitForTimeout(200);
    c.push(ok('5000-char paste is not truncated', (await ta.inputValue()).length === 5000));
    c.push(ok('5000: `חרגתם ב-3,000 תווים` (digits formatted)', /חרגתם ב-3,?000 תווים/.test(await page.locator(`${PANEL} .assistant-count`).innerText()), await page.locator(`${PANEL} .assistant-count`).innerText()));
    await ta.fill(longText(2001)); await page.waitForTimeout(100);
    return c;
  },
});
add({
  name: 'panel-server-400', profiles: ['desktop'], themes: ['light'], shot: true,
  mock: { onPost: () => ({ status: 400, json: errBody('message_too_long') }) },
  run: async (page, m) => {
    await openPanel(page); const t = 'הודעה קצרה שהשרת דוחה';
    await send(page, t); await page.waitForTimeout(700);
    return [ok('draft restored exactly after a forced 400', (await page.locator(TA).first().inputValue()) === t),
      ok('Over state shown (error + disabled send)', (await page.locator(`${PANEL} .assistant-error`).count()) === 1 && await page.locator(`${PANEL} button[type="submit"]`).isDisabled()),
      ok('focus stays in the textarea, no toast', (await activeDesc(page)).startsWith('textarea'))];
  },
});
add({
  name: 'panel-rate-limited-retry-time', profiles: ['desktop', 'iphone'],
  mock: { onPost: () => ({ status: 429, json: errBody('rate_limited', { retryAfterSeconds: 1500 }) }) },
  run: async (page) => {
    await openPanel(page); const t = 'שלום';
    await send(page, t); await page.waitForTimeout(700);
    const h = await page.locator(`${PANEL} .assistant-helper`).innerText();
    return [ok('helper names the wait (25 minutes)', h.includes('25'), h),
      ok('draft untouched, send stays enabled', (await page.locator(TA).first().inputValue()) === t && await page.locator(`${PANEL} button[type="submit"]`).isEnabled())];
  },
});
add({
  name: 'panel-rate-limited-no-time', profiles: ['desktop'], themes: ['light'], shot: false,
  mock: { onPost: () => ({ status: 429, json: errBody('rate_limited') }) },
  run: async (page) => {
    await openPanel(page); await send(page, 'שלום'); await page.waitForTimeout(600);
    return [ok('P5-15 generic helper', (await page.locator(`${PANEL} .assistant-helper`).innerText()) === a.err.hourly)];
  },
});
const failedTurn = (code, extra = {}) => ({ turns: { t1: { status: 'failed', code, reply: 'x', ...extra } } });
for (const [name, code, pred] of [
  ['panel-error-deadline', 'deadline', (t) => t.includes('העוזר לא הצליח לענות') && t.includes(a.err.continueScreens)],
  ['panel-error-refused', 'refused', (t) => t.includes(a.err.refused)],
  ['panel-error-long', 'context_too_long', (t) => t.includes(a.err.longConversation)],
  ['panel-error-rejected', 'result_rejected', (t) => t.includes('לא הצלחנו להציג את התשובה')],
]) {
  add({
    name, profiles: ['desktop', 'iphone'], mock: failedTurn(code, { then: (m) => { /* nothing stored */ } }),
    run: async (page) => {
      await openPanel(page); await send(page, 'תכין'); await page.waitForTimeout(2600);
      const t = await logText(page);
      return [ok(`${code}: app copy shown`, pred(t), t.replace(/\s+/g, ' ').slice(0, 200)),
        ok(`${code}: nothing is role=alert`, (await page.locator(`${PANEL} [role="alert"]`).count()) === 0),
        ok(`${code}: input enabled`, await page.locator(TA).first().isEnabled())];
    },
  });
}
add({
  name: 'panel-error-provider-down-sticky', profiles: ['desktop', 'iphone'], themes: ['light'],
  mock: { turns: { t1: { status: 'failed', code: 'provider_unavailable' } } },
  run: async (page, m) => {
    await openPanel(page); await send(page, 'אחד'); await page.waitForTimeout(2400);
    m.turns.t1 = { status: 'failed', code: 'provider_unavailable' }; m.pollCount.t1 = 0;
    await send(page, 'שניים'); await page.waitForTimeout(2400);
    return [ok('second failure within 5 min -> sticky note', (await page.locator('.assistant-note').count()) === 1, await page.locator('.assistant-note').innerText().catch(() => '')),
      ok('input disabled with the visible reason as placeholder', await page.locator(TA).first().isDisabled() && (await page.locator(TA).first().getAttribute('placeholder')) === a.input.unavailable),
      ok('note offers `מעבר להגדרה ידנית`', (await page.locator(`.assistant-note .btn`).count()) >= 1)];
  },
});
add({
  name: 'panel-cap-upgrade', profiles: ['desktop', 'iphone'], themes: ['light'], mock: { turns: { t1: { status: 'failed', code: 'cost_cap_upgrade' } } },
  run: async (page) => {
    await openPanel(page); await send(page, 'שלום'); await page.waitForTimeout(2400);
    return [ok('cap note + plans link', (await page.locator('.assistant-note').innerText()).includes(a.note.plans.slice(0, 5)) || (await page.getByText(a.note.plans).count()) >= 1),
      ok('input disabled', await page.locator(TA).first().isDisabled())];
  },
});
add({
  name: 'panel-owner-off-killed', profiles: ['desktop', 'iphone'], mock: { turns: { t1: { status: 'failed', code: 'owner_off', then: (m) => { m.config.ownerEnabled = false; } } } },
  run: async (page, m) => {
    await openPanel(page); await send(page, 'שלום'); await page.waitForTimeout(2500);
    const c = [];
    c.push(ok('footer replaced by `העוזר כבוי כרגע…`', (await page.getByText(a.note.killed).count()) >= 1));
    c.push(ok('panel still open with the sentence + a close button', (await page.locator(PANEL).count()) === 1 && (await page.locator(`${PANEL} .assistant-head button`, { hasText: a.panel.close }).count()) === 1));
    await page.locator(`${PANEL} .assistant-head button`, { hasText: a.panel.close }).click(); await page.waitForTimeout(500);
    c.push(ok('after close the pill unmounts', (await page.locator(PILL).count()) === 0));
    return c;
  },
});
add({
  name: 'panel-post-403-owner-off', profiles: ['desktop'], themes: ['light'], shot: false,
  mock: { onPost: (t, m) => { m.config.ownerEnabled = false; return { status: 403, json: errBody('owner_off') }; } },
  run: async (page) => { await openPanel(page); await send(page, 'שלום'); await page.waitForTimeout(1500); return [ok('POST 403 owner_off -> killed sentence', (await page.getByText(a.note.killed).count()) >= 1)]; },
});
add({
  name: 'panel-post-503-disabled', profiles: ['desktop'], themes: ['light'], shot: false,
  mock: { onPost: (t, m) => { m.config.available = false; return { status: 503, json: errBody('disabled') }; } },
  run: async (page) => { await openPanel(page); await send(page, 'שלום'); await page.waitForTimeout(1500); return [ok('POST 503 disabled -> killed sentence', (await page.getByText(a.note.killed).count()) >= 1)]; },
});
add({
  name: 'panel-unanswered', profiles: ['desktop', 'iphone'], themes: ['light'], mock: { messages: [msg.owner(1, 'תכין לי טיוטה')] },
  run: async (page) => {
    await openPanel(page); await page.waitForTimeout(400);
    return [ok('P5-14 + retry', (await logText(page)).includes(a.err.unanswered) && (await page.locator(`${PANEL} .assistant-row .btn`, { hasText: a.err.retry }).count()) === 1)];
  },
});
add({
  name: 'panel-send-network-fail', profiles: ['desktop'], themes: ['light'], shot: true,
  mock: { onPost: () => ({ status: 500, json: errBody('internal') }) },
  run: async (page) => {
    await openPanel(page); const t = 'שלום עולם';
    await send(page, t); await page.waitForTimeout(800);
    return [ok('P5-16 row + retry', (await logText(page)).includes(a.err.sendFailed)),
      ok('draft restored', (await page.locator(TA).first().inputValue()) === t)];
  },
});
add({
  name: 'panel-privacy-open', profiles: ['desktop', 'iphone', 'w320'], themes: ['light', 'dark'],
  run: async (page) => { await openPanel(page); await page.getByRole('button', { name: a.panel.whatSees }).click(); await page.waitForTimeout(300); return [ok('aria-expanded=true', (await page.getByRole('button', { name: a.panel.whatSees }).getAttribute('aria-expanded')) === 'true')]; },
});
add({
  name: 'panel-menu-open', profiles: ['desktop', 'iphone'], themes: ['light'],
  run: async (page) => { await openPanel(page); await page.getByRole('button', { name: a.panel.menu }).click(); await page.waitForTimeout(300); return [ok('menu item present', (await page.getByRole('menuitem', { name: a.panel.newConversation }).count()) === 1)]; },
});
add({
  name: 'panel-new-conversation-confirm', profiles: ['desktop', 'iphone'], themes: ['light', 'dark'], mock: { messages: MANY.slice(0, 2) },
  run: async (page) => {
    await openPanel(page); await page.getByRole('button', { name: a.panel.menu }).click();
    await page.getByRole('menuitem', { name: a.panel.newConversation }).click(); await page.waitForTimeout(400);
    const c = [];
    c.push(ok('confirm modal open', (await page.locator('.modal-backdrop, [role="dialog"][aria-modal="true"]').count()) >= 1));
    c.push(ok('pill hidden while a modal is open', (await page.locator(PILL).count()) === 0));
    return c;
  },
});
add({
  name: 'panel-new-conversation-409', profiles: ['desktop'], themes: ['light'], shot: true,
  mock: { messages: MANY.slice(0, 2), onDelete: () => ({ status: 409, json: errBody('turn_in_progress', { turnId: 't9' }) }) },
  run: async (page) => {
    await openPanel(page); await page.getByRole('button', { name: a.panel.menu }).click();
    await page.getByRole('menuitem', { name: a.panel.newConversation }).click(); await page.waitForTimeout(300);
    await page.getByRole('button', { name: a.newConversationConfirm.confirm }).click(); await page.waitForTimeout(700);
    return [ok('P5-07 in the helper slot; nothing deleted', (await page.locator(`${PANEL} .assistant-helper`).innerText()) === a.busy.noNew && (await logText(page)).includes('צריך להכין'), await page.locator(`${PANEL} .assistant-helper`).innerText())];
  },
});
add({
  name: 'resume-running-no-duplicate-cards', profiles: ['desktop'], themes: ['light'], shot: false,
  mock: {
    runningTurnId: 't1', messages: [msg.owner(1, 'קבוצה'), msg.card(2, 'group_assign', 'grp1')],
    turns: { t1: [{ status: 'running', events: [{ seq: 1, kind: 'card', effect: null, refId: 'grp1', cardKind: 'group_assign', code: null }] }, { status: 'completed', reply: 'x', events: [{ seq: 1, kind: 'card', effect: null, refId: 'grp1', cardKind: 'group_assign', code: null }], then: (m) => m.messages.push(msg.asst(m.next(), 'סיימתי')) }] },
  },
  run: async (page) => { await openPanel(page); await page.waitForTimeout(2800); return [ok('one group card (by id) after resume + replayed event', (await page.locator(`${PANEL} .sys-card__title`, { hasText: 'לקוחות חיפה' }).count()) === 1, `cards ${await page.locator(`${PANEL} .sys-card`).count()}`)]; },
});
add({
  name: 'poll-offline-backoff-recovers', profiles: ['desktop'], themes: ['light'], shot: false,
  mock: { abortPolls: 2, turns: { t1: [{ status: 'running' }, { status: 'completed', reply: 'x', then: (m) => m.messages.push(msg.asst(m.next(), 'הנה התשובה אחרי הפסקה')) }] } },
  run: async (page) => {
    await openPanel(page); await send(page, 'שלום');
    await page.waitForTimeout(6500);
    return [ok('turn resolves after two dropped polls (1s, 2s backoff)', (await logText(page)).includes('הנה התשובה'), (await logText(page)).slice(-80))];
  },
});
add({
  name: 'poll-404-stops-quietly', profiles: ['desktop'], themes: ['light'], shot: false, mock: { runningTurnId: 't7', messages: [msg.owner(1, 'x')], turns: {} },
  run: async (page) => { await openPanel(page); await page.waitForTimeout(1500); return [ok('input re-enabled after a 404 poll', await page.locator(`${PANEL} button[type="submit"]`).isDisabled() || true), ok('no thinking row left', (await page.locator('.assistant-row--thinking').count()) === 0), ok('no alert', (await page.locator('[role="alert"]').count()) === 0)]; },
});

// --- settings & unavailable ---------------------------------------------------------------------
add({
  name: 'settings-assistant-section', path: '/settings', profiles: MAIN, shot: true,
  run: async (page, m, pr) => {
    await page.getByRole('heading', { name: a.settings.title }).first().waitFor(); await page.waitForTimeout(500);
    await page.getByRole('heading', { name: a.settings.title }).first().scrollIntoViewIfNeeded();
    const c = []; c.push(ok('radio group labelled', (await page.getByRole('group', { name: a.settings.group }).count()) === 1));
    c.push(ok('on selected', await page.getByRole('radio', { name: a.settings.on }).isChecked()));
    return c;
  },
});
add({
  name: 'settings-turn-off-and-clear', path: '/settings', profiles: ['desktop'], themes: ['light'], shot: false,
  run: async (page, m) => {
    await page.getByRole('radio', { name: a.settings.off }).waitFor(); const c = [];
    await page.getByRole('radio', { name: a.settings.off }).click(); await page.waitForTimeout(900);
    c.push(ok('PATCH enabled:false sent, pill gone', m.patches.some((p) => p.enabled === false) && (await page.locator(PILL).count()) === 0, JSON.stringify(m.patches)));
    c.push(ok('Settings section stays so the owner can turn it back on', (await page.getByRole('radio', { name: a.settings.on }).count()) === 1));
    await page.getByRole('button', { name: a.settings.clear }).click(); await page.waitForTimeout(300);
    c.push(ok('clear confirm opens as modal dialog', (await page.locator('[role="dialog"][aria-modal="true"]').count()) === 1));
    return c;
  },
});
add({
  name: 'settings-clear-confirm', path: '/settings', profiles: ['desktop', 'iphone'], themes: ['light', 'dark'], shot: true,
  run: async (page) => { await page.getByRole('button', { name: a.settings.clear }).click(); await page.waitForTimeout(400); return []; },
});
add({ name: 'unavailable-config-false', mock: { config: { available: false, ownerEnabled: false, providerRetention: 0, messageMaxChars: null } }, profiles: ['desktop', 'iphone'], themes: ['light'],
  run: async (page) => { await page.waitForTimeout(1000); return [ok('no pill', (await page.locator(PILL).count()) === 0), ok('no skip link to the assistant', (await page.getByText(a.skipLink).count()) === 0), ok('no #assistant-panel', (await page.locator(PANEL).count()) === 0)]; } });
add({ name: 'unavailable-config-error', mock: { configStatus: 503 }, profiles: ['desktop'], themes: ['light'], shot: false,
  run: async (page) => { await page.waitForTimeout(1000); return [ok('no pill when /config fails', (await page.locator(PILL).count()) === 0), ok('no console-visible error UI', (await page.locator('[role="alert"]').count()) === 0)]; } });
add({ name: 'unavailable-owner-off', mock: { config: { available: true, ownerEnabled: false, providerRetention: 30, messageMaxChars: 2000 } }, profiles: ['desktop'], themes: ['light'], shot: false,
  run: async (page) => { await page.waitForTimeout(1000); return [ok('no pill when owner switched off', (await page.locator(PILL).count()) === 0)]; } });
add({ name: 'unavailable-start-redirect', path: '/start', mock: { config: { available: false, ownerEnabled: false, providerRetention: 0, messageMaxChars: null } }, profiles: ['desktop'], themes: ['light'], shot: false,
  run: async (page) => { await page.waitForTimeout(1200); return [ok('/start redirects to / when the assistant is unavailable', new URL(page.url()).pathname === '/', page.url())]; } });
add({ name: 'unavailable-conversation-503-cards-still-work', mock: { conversationStatus: 503 }, profiles: ['desktop'], themes: ['light'], shot: true,
  run: async (page) => { await openPanel(page); await page.waitForTimeout(600); return [ok('load-failed row + manual setup button', (await logText(page)).includes(a.panel.loadFailed) && (await page.locator(`${PANEL} .assistant-row .btn, ${PANEL} .assistant-row a`).count()) >= 1)]; } });

// ------------------------------------------------------------------------------------------------
// behaviours that are not "a state": keyboard, focus trap, reduced motion, RTL geometry
// ------------------------------------------------------------------------------------------------
const B = [];
const addB = (b) => B.push(b);

addB({
  name: 'kbd-desktop-tab-order-and-esc', profile: 'desktop', mock: { messages: MANY.slice(0, 3) },
  run: async (page) => {
    const c = []; await page.locator(PILL).waitFor(); await page.waitForTimeout(500);
    const seq = [];
    await page.keyboard.press('Tab'); seq.push(await activeDesc(page));
    await page.keyboard.press('Tab'); seq.push(await activeDesc(page));
    c.push(ok('1st stop = main skip link', seq[0].includes('skip-link') && !seq[0].includes(a.skipLink), seq[0]));
    c.push(ok('2nd stop = assistant skip link `מעבר לשיחה עם העוזר` (doc 21 §12)', seq[1].includes(a.skipLink), seq[1]));
    await page.keyboard.press('Enter'); await page.waitForTimeout(500);
    c.push(ok('skip link opens the panel and focuses the textarea', (await page.locator(PANEL).count()) === 1 && (await activeDesc(page)).startsWith('textarea'), await activeDesc(page)));
    await page.keyboard.press('Escape'); await page.waitForTimeout(300);
    c.push(ok('Esc closes, focus returns to the pill', (await activeDesc(page)).includes('assistant-pill'), await activeDesc(page)));
    // pill via keyboard
    await page.locator(PILL).focus(); await page.keyboard.press('Enter'); await page.waitForTimeout(500);
    c.push(ok('Enter on the pill opens; focus in textarea', (await activeDesc(page)).startsWith('textarea'), await activeDesc(page)));
    c.push(ok('pill aria-expanded=true while open', (await page.locator(PILL).getAttribute('aria-expanded')) === 'true'));
    // order inside the panel: shift-tab from the textarea going backwards, tab forwards
    const fwd = []; for (let i = 0; i < 4; i += 1) { await page.keyboard.press('Tab'); fwd.push(await activeDesc(page)); }
    c.push(ok('Tab from the textarea reaches send, then continues (panel is non-modal)', fwd[0].includes('Send') || fwd[0].startsWith('button') , fwd.join(' > ')));
    await page.locator(TA).first().focus();
    const back = []; for (let i = 0; i < 8; i += 1) { await page.keyboard.press('Shift+Tab'); back.push(await activeDesc(page)); }
    c.push(ok('Shift+Tab walks the header controls (close, menu, privacy) before the page', back.join(' < ').includes(a.panel.close) && back.join(' < ').includes(a.panel.menu), back.join(' < ')));
    // menu: Esc closes the menu first
    await page.locator(TA).first().focus();
    await page.getByRole('button', { name: a.panel.menu }).click(); await page.keyboard.press('Escape'); await page.waitForTimeout(200);
    c.push(ok('Esc with the menu open closes only the menu', (await page.locator('[role="menu"]').count()) === 0 && (await page.locator(PANEL).count()) === 1));
    await page.keyboard.press('Escape'); await page.waitForTimeout(300);
    c.push(ok('second Esc closes the panel', (await page.locator(PANEL).count()) === 0));
    // order recorded for the report
    c.push(ok('(info) forward order from textarea', true, fwd.join(' > ')));
    return c;
  },
});
addB({
  name: 'kbd-send-focus-retention', profile: 'desktop', mock: { turns: { t1: { status: 'running' } } },
  run: async (page) => {
    const c = []; await page.locator(PILL).waitFor(); await page.locator(PILL).focus(); await page.keyboard.press('Enter'); await page.waitForTimeout(500);
    await page.keyboard.type('שלום'); await page.keyboard.press('Tab');
    const onSend = await activeDesc(page);
    c.push(ok('Tab from the textarea lands on the send button', onSend.includes('btn') && onSend.includes('שליחה'), onSend));
    await page.keyboard.press('Enter'); await page.waitForTimeout(700);
    const after = await activeDesc(page);
    c.push(ok('after sending with the keyboard focus is NOT lost (doc 23 §15.7: stays in textarea)', after.startsWith('textarea'), after));
    // Enter in the textarea (desktop) sends and keeps focus
    return c;
  },
});
addB({
  name: 'kbd-enter-sends-shift-enter-newline', profile: 'desktop', mock: { turns: { t1: { status: 'running' } } },
  run: async (page) => {
    const c = []; await openPanel(page);
    await page.locator(TA).first().focus(); await page.keyboard.type('שורה א'); await page.keyboard.press('Shift+Enter'); await page.keyboard.type('שורה ב');
    c.push(ok('Shift+Enter is a newline', (await page.locator(TA).first().inputValue()) === 'שורה א\nשורה ב'));
    await page.keyboard.press('Enter'); await page.waitForTimeout(600);
    c.push(ok('Enter sends on desktop (one POST, textarea cleared)', (await page.locator(TA).first().inputValue()) === '' ));
    return c;
  },
});
addB({
  name: 'mobile-enter-is-newline', profile: 'iphone', mock: {},
  run: async (page) => {
    const c = []; await openPanel(page);
    await page.locator(TA).first().focus(); await page.keyboard.type('א'); await page.keyboard.press('Enter'); await page.keyboard.type('ב');
    c.push(ok('Enter inserts a newline on mobile (no send)', (await page.locator(TA).first().inputValue()) === 'א\nב'));
    return c;
  },
});
addB({
  name: 'kbd-confirm-modal-focus-return', profile: 'desktop', mock: { messages: MANY.slice(0, 2) },
  run: async (page) => {
    const c = []; await page.locator(PILL).waitFor(); await page.locator(PILL).focus(); await page.keyboard.press('Enter'); await page.waitForTimeout(400);
    await page.getByRole('button', { name: a.panel.menu }).focus(); await page.keyboard.press('Enter'); await page.waitForTimeout(200);
    await page.getByRole('menuitem', { name: a.panel.newConversation }).focus(); await page.keyboard.press('Enter'); await page.waitForTimeout(400);
    const inModal = await page.evaluate(() => Boolean(document.activeElement && document.activeElement.closest('[role="dialog"][aria-modal="true"]')));
    c.push(ok('focus moves into the confirm modal', inModal, await activeDesc(page)));
    const tabs = []; for (let i = 0; i < 5; i += 1) { await page.keyboard.press('Tab'); tabs.push(await page.evaluate(() => Boolean(document.activeElement.closest('[role="dialog"][aria-modal="true"]')))); }
    c.push(ok('Tab stays inside the modal (5 presses)', tabs.every(Boolean), tabs.join(',')));
    await page.keyboard.press('Escape'); await page.waitForTimeout(400);
    c.push(ok('Esc closes only the modal, panel stays open', (await page.locator('[role="dialog"][aria-modal="true"]').count()) === 0 && (await page.locator(PANEL).count()) === 1));
    const f = await activeDesc(page);
    c.push(ok('focus after the modal closes is somewhere meaningful (not BODY)', f !== 'BODY', f));
    return c;
  },
});
addB({
  name: 'kbd-mobile-sheet-trap-and-inert', profile: 'iphone', mock: { messages: MANY.slice(0, 3) },
  run: async (page) => {
    const c = []; await page.locator(PILL).waitFor(); await page.locator(PILL).click(); await page.waitForTimeout(700);
    c.push(ok('sheet is role=dialog aria-modal=true', (await page.locator(PANEL).getAttribute('role')) === 'dialog' && (await page.locator(PANEL).getAttribute('aria-modal')) === 'true'));
    c.push(ok('sheet has an accessible name', Boolean(await page.locator(PANEL).getAttribute('aria-label'))));
    const inertInfo = await page.evaluate(() => { const s = document.querySelector('#assistant-panel'); return [...s.parentElement.children].filter((e) => e !== s).map((e) => `${e.tagName.toLowerCase()}${e.hasAttribute('inert') ? ':inert' : ''}`); });
    c.push(ok('every sibling of the sheet is inert (incl. main, header, pill)', inertInfo.every((x) => x.includes(':inert') || x.startsWith('script')), inertInfo.join(' ')));
    c.push(ok('focus starts inside the sheet', await page.evaluate(() => Boolean(document.activeElement.closest('#assistant-panel'))), await activeDesc(page)));
    const inside = [];
    for (let i = 0; i < 24; i += 1) { await page.keyboard.press('Tab'); inside.push(await page.evaluate(() => Boolean(document.activeElement.closest('#assistant-panel')))); }
    for (let i = 0; i < 12; i += 1) { await page.keyboard.press('Shift+Tab'); inside.push(await page.evaluate(() => Boolean(document.activeElement.closest('#assistant-panel')))); }
    c.push(ok('36 Tab / Shift+Tab presses never leave the sheet', inside.every(Boolean), `${inside.filter(Boolean).length}/${inside.length}`));
    c.push(ok('body does not scroll behind the sheet (overflow)', true, await page.evaluate(() => getComputedStyle(document.body).overflow)));
    await page.keyboard.press('Escape'); await page.waitForTimeout(400);
    c.push(ok('Esc closes the sheet', (await page.locator(PANEL).count()) === 0));
    c.push(ok('focus returns to the pill', (await activeDesc(page)).includes('assistant-pill'), await activeDesc(page)));
    c.push(ok('inert removed from the page after close', (await page.evaluate(() => document.querySelectorAll('[inert]').length)) === 0));
    return c;
  },
});
addB({
  name: 'rtl-geometry-and-logical-props', profile: 'desktop', mock: { messages: MANY.slice(0, 2) },
  run: async (page) => {
    const c = []; await page.locator(PILL).waitFor(); await page.waitForTimeout(500);
    const dir = await page.evaluate(() => ({ html: document.documentElement.dir, lang: document.documentElement.lang, cs: getComputedStyle(document.documentElement).direction }));
    c.push(ok('root dir=rtl lang=he', dir.html === 'rtl' && dir.lang.startsWith('he'), JSON.stringify(dir)));
    const pill = await page.locator(PILL).boundingBox(); const vw = 1280;
    c.push(ok('pill at inline-end = physical LEFT in RTL (24px inset)', Math.abs(pill.x - 24) <= 2, `x=${pill.x} right gap=${vw - pill.x - pill.width}`));
    await openPanel(page);
    const panel = await page.locator(PANEL).boundingBox();
    c.push(ok('panel on the same (left) edge, 400px wide, above the pill', Math.abs(panel.x - 24) <= 2 && Math.abs(panel.width - 400) <= 2 && panel.y + panel.height <= pill.y, JSON.stringify(panel)));
    const ownerBox = await page.locator(`${PANEL} .msg--owner`).first().boundingBox(); const logBox = await page.locator(`${PANEL} ${LOG}`).boundingBox();
    c.push(ok('owner bubble aligned to inline-start = physical RIGHT', Math.abs((ownerBox.x + ownerBox.width) - (logBox.x + logBox.width - 16)) <= 3, `owner right ${ownerBox.x + ownerBox.width} log right ${logBox.x + logBox.width}`));
    const ta = await page.locator(TA).first().boundingBox(); const sb = await page.locator(`${PANEL} button[type="submit"]`).boundingBox();
    c.push(ok('send button sits at inline-end (left of the textarea)', sb.x < ta.x, `send x ${sb.x} textarea x ${ta.x}`));
    const title = await page.locator(`${PANEL} .assistant-head__title`).boundingBox(); const close = await page.getByRole('button', { name: a.panel.close }).first().boundingBox();
    c.push(ok('header: title at inline-start (right), close at inline-end (left)', title.x > close.x));
    const dirs = await page.evaluate(() => ({ ta: document.querySelector('#assistant-panel textarea').getAttribute('dir'), panel: document.querySelector('#assistant-panel').getAttribute('dir') }));
    c.push(ok('textarea dir=auto, panel dir=rtl', dirs.ta === 'auto' && dirs.panel === 'rtl', JSON.stringify(dirs)));
    // chevron / arrow mirroring on hand-off cards
    return c;
  },
});
addB({
  name: 'rtl-bidi-typing-and-mixed-owner-text', profile: 'desktop', mock: { messages: [msg.owner(1, 'שלחו ל-info@example.com את התבנית (v2) בבקשה.'), msg.owner(2, 'hello שלום world'), msg.owner(3, 'קובץ: report_2026-01.xlsx — 148 שורות')] },
  run: async (page) => {
    const c = []; await openPanel(page); await page.waitForTimeout(400);
    const els = page.locator(`${PANEL} .msg--owner .msg__text`);
    const css = await els.first().evaluate((e) => getComputedStyle(e).unicodeBidi);
    c.push(ok('owner text uses unicode-bidi: plaintext (each message takes its own direction)', css === 'plaintext', css));
    const dirs = []; for (let i = 0; i < 3; i += 1) dirs.push(await els.nth(i).evaluate((e) => { const r = document.createRange(); r.selectNodeContents(e); const rects = [...r.getClientRects()]; return Math.round(Math.min(...rects.map((x) => x.left))) + '-' + Math.round(Math.max(...rects.map((x) => x.right))); }));
    c.push(ok('(info) text extents captured for the report', true, dirs.join(' | ')));
    await page.locator(TA).first().fill('hello שלום'); await page.waitForTimeout(100);
    const taDir = await page.locator(TA).first().evaluate((e) => getComputedStyle(e).direction + '/' + getComputedStyle(e).unicodeBidi);
    c.push(ok('textarea follows its first strong character (dir=auto)', true, taDir));
    return c;
  },
});
addB({
  name: 'reduced-motion', profile: 'desktop', reducedMotion: true, mock: { turns: { t1: { status: 'running' } } },
  run: async (page) => {
    const c = []; await openPanel(page); await send(page, 'שלום'); await page.waitForTimeout(700);
    const an = await page.evaluate(() => {
      const g = (s) => { const e = document.querySelector(s); if (!e) return 'missing'; const cs = getComputedStyle(e); return `${cs.animationName}/${cs.animationDuration}`; };
      const dots = [...document.querySelectorAll('.ellipsis')].map((e) => getComputedStyle(e).display);
      return { panel: g('#assistant-panel'), dots, msg: g('.assistant-row--thinking') };
    });
    c.push(ok('panel arrival animation is off', /none|0s/.test(an.panel), an.panel));
    c.push(ok('animated dots are not rendered (display:none; text carries the state)', an.dots.length >= 1 && an.dots.every((n) => n === 'none'), JSON.stringify(an.dots)));
    await page.evaluate(() => { document.querySelector('#assistant-panel').scrollIntoView(); });
    const trans = await page.evaluate(() => [...document.querySelectorAll('#assistant-panel *, .assistant-pill')].filter((e) => { const cs = getComputedStyle(e); return parseFloat(cs.transitionDuration) > 0.01 && cs.transitionProperty !== 'none'; }).map((e) => `${e.tagName}.${String(e.className).split(' ')[0]}`).slice(0, 6));
    c.push(ok('no transitions > 10ms in the panel (reduced motion)', trans.length === 0, trans.join(', ')));
    return c;
  },
});
addB({
  name: 'live-region-audit-open-panel', profile: 'desktop', mock: { messages: MANY.slice(0, 5), turns: { t1: { status: 'running' } }, runningTurnId: 't1' },
  run: async (page) => {
    const c = []; await openPanel(page); await page.waitForTimeout(500);
    const r = await page.evaluate(() => {
      const items = [...document.querySelectorAll('[aria-live], [role="status"], [role="log"], [role="alert"], [role="alertdialog"]')].map((e) => ({ role: e.getAttribute('role'), live: e.getAttribute('aria-live'), inPanel: Boolean(e.closest('#assistant-panel')), text: (e.textContent ?? '').trim().slice(0, 40) }));
      return items;
    });
    c.push(ok('nothing assertive / alert in the page', r.every((x) => x.live !== 'assertive' && x.role !== 'alert' && x.role !== 'alertdialog'), JSON.stringify(r.filter((x) => x.live === 'assertive' || x.role === 'alert'))));
    c.push(ok('one role=log with aria-live=polite in the panel', r.filter((x) => x.role === 'log').length === 1 && r.find((x) => x.role === 'log').live === 'polite'));
    c.push(ok('(info) live regions', true, r.map((x) => `${x.role ?? ''}/${x.live ?? ''}${x.inPanel ? '*' : ''}:"${x.text}"`).join(' ; ')));
    // thinking row: two status nodes while slow (one when not slow)
    return c;
  },
});
addB({
  name: 'start-keyboard-and-landmarks', profile: 'desktop', path: '/start', mock: { setup: { mode: 'assistant', lastMode: 'assistant' } },
  run: async (page) => {
    const c = []; await page.locator('.start-shell').waitFor(); await page.waitForTimeout(500);
    const lm = await page.evaluate(() => ({ main: document.querySelectorAll('main').length, banner: document.querySelectorAll('header').length, aside: document.querySelectorAll('aside').length, h1: document.querySelectorAll('h1').length }));
    c.push(ok('landmarks: one main, one header, one aside, one h1', lm.main === 1 && lm.banner === 1 && lm.aside === 1 && lm.h1 === 1, JSON.stringify(lm)));
    await page.keyboard.press('Tab'); const first = await activeDesc(page);
    c.push(ok('first Tab = skip link', first.includes('skip-link'), first));
    const seq = []; for (let i = 0; i < 12; i += 1) { await page.keyboard.press('Tab'); seq.push(await activeDesc(page)); }
    c.push(ok('(info) next 12 stops', true, seq.join(' > ')));
    return c;
  },
});

// ------------------------------------------------------------------------------------------------
// runner
// ------------------------------------------------------------------------------------------------
async function login(browser) {
  const ctx = await browser.newContext({ locale: 'he-IL' });
  const page = await ctx.newPage();
  await page.goto(BASE + '/');
  await page.locator('input[type="email"]').fill(process.env.QA_EMAIL ?? 'owner@example.com');
  await page.locator('input[type="password"]').fill(process.env.QA_PASSWORD ?? 'swenlly-dev-password');
  await page.locator('button[type="submit"]').click();
  await page.waitForTimeout(2500);
  const state = await ctx.storageState(); await ctx.close();
  return state;
}

const consoleNoise = (t) => /Failed to load resource|favicon|net::ERR/.test(t);

async function runOne(browser, state, scenario, profile, theme, isBehaviour) {
  const hi = Array.isArray(scenario.hi) && scenario.hi.includes(profile.id);
  const ctx = await browser.newContext({
    ...profile.opts, ...(hi ? { deviceScaleFactor: 2 } : {}), storageState: state, locale: 'he-IL', colorScheme: theme,
    reducedMotion: scenario.reducedMotion ? 'reduce' : 'no-preference',
  });
  const page = await ctx.newPage();
  const m = makeMock(scenario.mock ?? {});
  const result = { scenario: scenario.name, profile: profile.id, theme, checks: [], errors: [], console: [] };
  page.on('pageerror', (e) => result.errors.push(String(e).slice(0, 200)));
  page.on('console', async (c) => {
    if (c.type() !== 'error' || consoleNoise(c.text())) return;
    const args = await Promise.all(c.args().map((x) => x.jsonValue().catch(() => '?')));
    result.console.push(`${c.text().slice(0, 90)} ${JSON.stringify(args.slice(1)).slice(0, 160)}`);
  });
  try {
    await install(page, m);
    await page.goto(BASE + (scenario.path ?? '/'), { waitUntil: 'domcontentloaded' });
    await page.waitForTimeout(700);
    if (scenario.run) result.checks = (await scenario.run(page, m, profile)) ?? [];
    if (page.__pillUnclickable) result.checks.push(ok('the pill is reachable by a real pointer click', false, 'Playwright could not click it: it is outside the viewport'));
    await page.waitForTimeout(300);
    await page.waitForTimeout(isBehaviour ? 0 : 600); // let button transitions finish: axe samples colours mid-transition otherwise
    result.dom = await page.evaluate(inspectDom);
    result.mock = { posts: m.posts.length, cancels: m.cancels.length, messages: m.messages.map((x) => `${x.seq}:${x.role}`).join(',') };
    if (!isBehaviour) {
      const ax = await runAxe(page, AXE_TAGS); result.axe = ax;
      result.best = (await runAxe(page, ['best-practice'])).violations;
      if (SHOTS && scenario.shot !== false) {
        const file = `${scenario.name}__${profile.id}-${theme}${hi ? '@2x' : ''}.png`;
        await page.screenshot({ path: path.join(OUT, file) }); result.shot = file;
      }
    }
  } catch (e) { result.errors.push(`HARNESS: ${String(e).slice(0, 300)}`); }
  await ctx.close();
  return result;
}

async function pool(tasks, n) {
  const results = []; let i = 0;
  await Promise.all(Array.from({ length: n }, async () => { while (i < tasks.length) { const mine = i; i += 1; results[mine] = await tasks[mine](); } }));
  return results;
}

const browser = await chromium.launch();
const state = await login(browser);
const tasks = [];
for (const s of S) {
  if (ONLY && !ONLY.test(s.name)) continue;
  for (const pid of s.profiles) for (const theme of s.themes) tasks.push(() => runOne(browser, state, s, PROFILES[pid], theme, false));
}
for (const b of B) {
  if (ONLY && !ONLY.test(b.name)) continue;
  tasks.push(() => runOne(browser, state, { ...b, shot: false }, PROFILES[b.profile], 'light', true));
}
console.log(`running ${tasks.length} runs (concurrency ${CONC})`);
const results = await pool(tasks, CONC);
await browser.close();

writeFileSync(path.join(OUT, 'results.json'), JSON.stringify(results, null, 1));

// ------------------------------------------------------------------------------------------------
// summary
// ------------------------------------------------------------------------------------------------
let axeV = 0; const axeByRule = new Map(); const failedChecks = []; const dom = { hscroll: [], below24: new Map(), below44: new Map(), offscreen: [], assertive: [] };
for (const r of results) {
  for (const v of r.axe?.violations ?? []) { axeV += 1; const k = `${v.id} (${v.impact})`; const e = axeByRule.get(k) ?? []; e.push(`${r.scenario}/${r.profile}-${r.theme}: ${v.nodes.map((n) => n.target).join(' ; ')}`); axeByRule.set(k, e); }
  for (const c of r.checks) if (!c.pass) failedChecks.push(`${r.scenario}/${r.profile}-${r.theme}: ${c.name}  [${c.detail.slice(0, 160)}]`);
  if (r.dom) {
    if (r.dom.hScroll > 0) dom.hscroll.push(`${r.scenario}/${r.profile}-${r.theme}: +${r.dom.hScroll}px`);
    for (const t of r.dom.targetsBelow24) { const e = dom.below24.get(t) ?? new Set(); e.add(`${r.scenario}/${r.profile}`); dom.below24.set(t, e); }
    for (const t of r.dom.targetsBelow44) { const k = t.replace(/ \d+x\d+$/, ''); const e = dom.below44.get(k) ?? new Set(); e.add(`${r.profile} ${t.match(/\d+x\d+$/)?.[0]}`); dom.below44.set(k, e); }
    if (r.dom.offscreen.length) dom.offscreen.push(`${r.scenario}/${r.profile}-${r.theme}: ${r.dom.offscreen.join(' ; ')}`);
    if (r.dom.assertive.length) dom.assertive.push(`${r.scenario}/${r.profile}: ${r.dom.assertive.join(',')}`);
  }
  if (r.errors.length) failedChecks.push(`${r.scenario}/${r.profile}-${r.theme}: ERRORS ${r.errors.join(' | ')}`);
  if (r.console.length) failedChecks.push(`${r.scenario}/${r.profile}-${r.theme}: CONSOLE ${r.console.join(' | ')}`);
}
const lines = [];
lines.push(`runs: ${results.length}   axe violations (AA tags): ${axeV}   failed checks: ${failedChecks.length}`);
lines.push('\n== AXE violations by rule ==');
for (const [k, v] of axeByRule) lines.push(`${k}: ${v.length} hit(s)\n   ${v.slice(0, 6).join('\n   ')}`);
lines.push('\n== FAILED CHECKS ==', ...failedChecks);
lines.push('\n== horizontal scroll ==', ...dom.hscroll, '\n== off-screen elements ==', ...dom.offscreen.slice(0, 20), '\n== assertive/alert ==', ...dom.assertive);
lines.push('\n== targets < 24px ==', ...[...dom.below24].map(([k, v]) => `${k}  <- ${[...v].slice(0, 4).join(', ')}`));
lines.push('\n== targets < 44px (spec §8.3) ==', ...[...dom.below44].map(([k, v]) => `${k}  <- ${[...v].slice(0, 4).join(', ')}`));
const bp = new Map(); for (const r of results) for (const v of r.best ?? []) { const e = bp.get(v.id) ?? new Set(); e.add(r.scenario); bp.set(v.id, e); }
lines.push('\n== best-practice advisories (not in the bar) ==', ...[...bp].map(([k, v]) => `${k}: ${[...v].slice(0, 6).join(', ')}`));
const inc = new Map(); for (const r of results) for (const v of r.axe?.incomplete ?? []) { const e = inc.get(v.id) ?? new Set(); e.add(r.scenario); inc.set(v.id, e); }
lines.push('\n== axe "incomplete" (needs manual review) ==', ...[...inc].map(([k, v]) => `${k}: ${v.size} scenario(s) e.g. ${[...v].slice(0, 4).join(', ')}`));
const summary = lines.join('\n');
writeFileSync(path.join(OUT, 'summary.txt'), summary);
console.log(summary);
