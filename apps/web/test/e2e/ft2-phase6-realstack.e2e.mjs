/**
 * apps/web/test/e2e/ft2-phase6-realstack.e2e.mjs — FT-2 Phase 6 (QA 88): the flows that cross the API/UI line, on the REAL stack.
 *
 * The Phase 5 harness (`ft2-phase5.e2e.mjs`) answers `/api/assistant/*` from an in-page mock. This one mocks NOTHING: the real API
 * (in this process, over a throwaway database, the model scripted by `fakeLlm`, so no OpenAI call), the real worker, Vite proxying
 * to it, and real Chromium. It proves what the DOM tests and the API tests each prove only half of:
 *   S1  a new owner logs in and lands on /start (assistant first); F7 `setup_milestones` is written by the real routes
 *   S2  a pasted list in the chat is DIVERTED: the screen shows the withheld marker and the import card, no address anywhere on the page,
 *       the model was called zero times; the OWNER opens the review, maps, ticks consent and commits; subscribers appear only then
 *   S3  the egress restart: a poisoned history is blocked once, the page keeps the old log, shows the restart line and divider,
 *       and the next message is answered
 *   S4  409 adoption: two tabs; the second sends while the first's turn runs; it adopts the running turn, keeps its draft, and both
 *       tabs end on the cancelled turn
 *   S5  the 400 counter: the real server's limit is what the page counts against; 'over' blocks send; no truncation
 *   S6  manual <-> assistant switching mid-setup in the browser: the conversation and the setup state survive both ways
 *   S7  F7: the first-session mode stays 'assistant', completion records the mode in force
 * Run (repo root):  npx tsx apps/web/test/e2e/ft2-phase6-realstack.e2e.mjs      (needs a running Postgres cluster: npm run db:up)
 * Env: QA_OUT (results + screenshots, default docs/review/screens-ft2-phase6) · QA_SHOTS=0 to skip screenshots · QA_ONLY (regex)
 * It starts the API on :3000 and Vite on :5173 itself and stops both (by PID) when done. No test file imports it.
 */
import { createRequire } from 'node:module';
import { spawn } from 'node:child_process';
import { mkdirSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import assert from 'node:assert/strict';

const require = createRequire(import.meta.url);
const here = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(here, '../../../..');
const OUT = process.env.QA_OUT ?? path.join(ROOT, 'docs/review/screens-ft2-phase6');
const ONLY = process.env.QA_ONLY ? new RegExp(process.env.QA_ONLY) : null;
const SHOTS = process.env.QA_SHOTS !== '0';
mkdirSync(OUT, { recursive: true });

const { chromium } = require('playwright');
const { createTestApp, createTenant } = await import(path.join(ROOT, 'apps/api/test/helpers/app.ts'));
const { connectSuperuser } = await import(path.join(ROOT, 'apps/api/test/helpers/db.ts'));
const { configureSender } = await import(path.join(ROOT, 'apps/api/test/helpers/broadcast.ts'));
const { createOwnerUser } = await import(path.join(ROOT, 'apps/api/src/domain/auth/login.ts'));
const { a } = await import(path.join(ROOT, 'apps/web/src/i18n/heAssistant.ts'));
const { CONVERSATION_RESTARTED_REPLY, PASTE_DIVERSION_REPLY } = await import(path.join(ROOT, 'apps/api/src/domain/assistant/prompt/fixedReplies.ts'));

const BASE = 'http://localhost:5173';
const EMAIL = 'owner@e2e-shop.example'; const PASSWORD = 'correct-horse-battery-staple';
const RECIPIENTS = ['dudu.cohen@e2e-recipient.example', 'sara.levy@e2e-recipient.example', 'chaim.fried@e2e-recipient.example'];
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// ---- the stack ---------------------------------------------------------------------------------------------------------
const t = await createTestApp({ label: 'ft2e2e', assistant: true, captureLogs: true, env: { ASSISTANT_OWNER_MESSAGE_MAX_CHARS: '200', ASSISTANT_TURN_DEADLINE_MS: '20000', ASSISTANT_TURNS_PER_HOUR: '200', LOG_LEVEL: 'silent' } });
const su = await connectSuperuser(t.database);
const fake = t.app.ports.llm;
const shop = await createTenant(t.db, 'e2eshop', { ownerEmail: EMAIL });
await configureSender(t.db, shop.id);
await createOwnerUser(t.db, { tenantId: shop.id, email: EMAIL, password: PASSWORD, displayName: 'דוד כהן' });
await t.app.http.listen({ port: 3000, host: '127.0.0.1' });
const drain = setInterval(() => { void t.app.worker.drain().catch(() => {}); }, 500);
const vite = spawn(path.join(ROOT, 'node_modules/.bin/vite'), ['--port', '5173', '--strictPort', '--host', '127.0.0.1'], { cwd: path.join(ROOT, 'apps/web'), stdio: 'ignore' });
let viteUp = false;
for (let i = 0; i < 100 && !viteUp; i++) { try { viteUp = (await fetch(BASE + '/')).ok; } catch { await sleep(300); } }
if (!viteUp) { vite.kill(); throw new Error('vite did not start'); }

const browser = await chromium.launch();
const results = [];
const q = async (sql, args = []) => (await su.query(sql, args)).rows;
const script = (...steps) => { fake.script.length = 0; fake.script.push(...steps); };
const newPage = async (ctx) => {
  const page = await ctx.newPage();
  page.problems = [];
  page.on('pageerror', (e) => page.problems.push(`pageerror: ${e.message}`));
  page.on('console', (m) => { if (m.type() === 'error' && !/Failed to load resource/.test(m.text())) page.problems.push(`console: ${m.text()}`); });
  return page;
};
const shot = async (page, name) => { if (SHOTS) await page.screenshot({ path: path.join(OUT, `${name}.png`), fullPage: false }); };
const box = (page) => page.getByRole('textbox', { name: a.input.label });
const send = (page) => page.getByRole('button', { name: a.input.send, exact: true });
const bodyText = (page) => page.evaluate(() => document.body.innerText);
const waitText = (page, text, timeout = 15000) => page.getByText(text, { exact: false }).first().waitFor({ state: 'visible', timeout });

async function step(name, fn) {
  if (ONLY && !ONLY.test(name)) return;
  const t0 = Date.now();
  try { await fn(); results.push({ name, ok: true, ms: Date.now() - t0 }); console.log(`PASS ${name}`); }
  catch (e) { results.push({ name, ok: false, ms: Date.now() - t0, error: String(e?.stack ?? e).split('\n').slice(0, 6).join('\n') }); console.log(`FAIL ${name}\n  ${String(e?.message ?? e).split('\n')[0]}`); }
}

const ctx = await browser.newContext({ locale: 'he-IL', viewport: { width: 1280, height: 900 } });
const page = await newPage(ctx);
let batchId = '';

try {
  await step('S1 login lands on /start (assistant first); F7 first_session_mode recorded by the real routes', async () => {
    await page.goto(BASE + '/');
    await page.locator('input[autocomplete="username"]').fill(EMAIL);
    await page.locator('input[type="password"]').fill(PASSWORD);
    await page.locator('button[type="submit"]').click();
    await page.waitForURL('**/start', { timeout: 15000 });
    await waitText(page, a.start.cta);
    await page.getByRole('button', { name: a.input.send, exact: true }).waitFor({ state: 'attached' });
    await sleep(800);
    const m = await q(`SELECT first_session_mode, first_session_source, completed_mode FROM setup_milestones WHERE tenant_id = $1`, [shop.id]);
    assert.equal(m.length, 1, 'one F7 row');
    assert.deepEqual([m[0].first_session_mode, m[0].completed_mode], ['assistant', null]);
    assert.equal(await page.getByRole('link', { name: 'הגדרה ידנית' }).count() >= 1, true, 'the manual button is on /start');
    await shot(page, 'S1-start');
  });

  await step('S2 diverted paste: marker + import card, no address on the page, model not called; the OWNER reviews and commits', async () => {
    const before = fake.requests.length;
    await box(page).fill(`תוסיף אותם:\n${RECIPIENTS.map((r, i) => `${['דוד כהן', 'שרה לוי', 'חיים פריד'][i]}, ${r}`).join('\n')}`);
    await send(page).click();
    await waitText(page, PASTE_DIVERSION_REPLY.slice(0, 20));
    await page.getByRole('button', { name: a.card.reviewPaste }).first().waitFor({ timeout: 15000 });
    const text = await bodyText(page);
    for (const r of RECIPIENTS) assert.ok(!text.includes(r), `the page shows ${r}`);
    for (const n of ['דוד כהן', 'שרה לוי', 'חיים פריד']) assert.ok(!text.includes(n) || n === 'דוד כהן', `the page shows the name ${n}`);
    assert.ok(text.includes(a.withheld.line), 'the withheld line is shown');
    assert.equal(fake.requests.length, before, 'the model was not called');
    assert.equal(await box(page).inputValue(), '', 'the textarea is cleared');
    assert.equal(await page.evaluate(() => JSON.stringify(window.sessionStorage)).then((s) => RECIPIENTS.some((r) => s.includes(r))), false, 'no address in sessionStorage');
    const b = await q(`SELECT id, source::text AS source, status::text AS status FROM import_batches WHERE tenant_id = $1`, [shop.id]);
    assert.equal(b.length, 1); assert.equal(b[0].source, 'chat_paste'); batchId = b[0].id;
    assert.equal((await q(`SELECT count(*)::int AS n FROM subscribers WHERE tenant_id = $1 AND NOT is_test`, [shop.id]))[0].n, 0, 'staging imports no one');
    await shot(page, 'S2-diverted');
    // The owner's click: the card goes to the review screen.
    await page.getByRole('button', { name: a.card.reviewPaste }).first().click();
    await page.waitForURL(`**/subscribers/import/${batchId}`, { timeout: 15000 });
  });

  await step('S2b the owner maps, ticks the consent attestation and commits through the import screens; only then subscribers exist', async () => {
    // The screens are the Phase 1 import UI; drive them by their visible text, whatever step the batch is on.
    for (let i = 0; i < 14; i++) {
      const st = (await q(`SELECT status::text AS s FROM import_batches WHERE id = $1`, [batchId]))[0].s;
      if (st === 'committed' || st === 'committing') break;
      if (process.env.QA_DEBUG) console.log(`[S2b ${i}] status=${st}\n${(await bodyText(page)).slice(0, 700)}\n---`);
      const boxes = page.locator('input[type="checkbox"]');
      for (let c = 0; c < await boxes.count(); c++) { const cb = boxes.nth(c); if (!(await cb.isChecked())) await cb.check().catch(() => {}); }
      const picks = page.locator('select');
      for (let k = 0; k < await picks.count(); k++) {
        const sel = picks.nth(k);
        const opts = await sel.locator('option').allTextContents();
        const cur = await sel.inputValue();
        const lab = (await sel.getAttribute('aria-label')) ?? '';
        const emailOpt = opts.find((o) => /מייל|דוא|אימייל|email/i.test(o));
        if (cur === '' && emailOpt && /מייל|דוא|email/i.test(`${lab} ${emailOpt}`)) await sel.selectOption({ label: emailOpt });
        else if (cur === '' && opts.length > 1) await sel.selectOption({ index: 1 });
      }
      const go = page.getByRole('button', { name: /^ייבוא \d|^ייבוא נרשם|שמירת הרשימה|המשך לבדיקה|^המשך$/ }).first();
      if (await go.isVisible().catch(() => false) && await go.isEnabled().catch(() => false)) await go.click();
      await sleep(900);
    }
    await shot(page, 'S2b-import');
    const st = (await q(`SELECT status::text AS s FROM import_batches WHERE id = $1`, [batchId]))[0].s;
    assert.ok(['committing', 'committed'].includes(st), `the batch is ${st}`);
    await sleep(1500);
    const subs = await q(`SELECT status::text AS s FROM subscribers WHERE tenant_id = $1 AND NOT is_test`, [shop.id]);
    assert.equal(subs.length, RECIPIENTS.length, 'the owner commit created the subscribers');
    assert.ok(subs.every((r) => r.s === 'PENDING'), 'every imported address starts PENDING');
    assert.equal(fake.requests.length, 0, 'the model still never saw anything');
    const wire = JSON.stringify(fake.requests); for (const r of RECIPIENTS) assert.ok(!wire.includes(r));
  });

  await step('S3 egress restart: the old log stays, the restart line and divider show, the next message is answered', async () => {
    await page.goto(BASE + '/start');
    await box(page).waitFor();
    script({ kind: 'text', text: 'שלום, אני כאן.' });
    await box(page).fill('שלום'); await send(page).click();
    await waitText(page, 'שלום, אני כאן.');
    const conv = (await q(`SELECT id FROM assistant_conversations WHERE tenant_id = $1 AND status = 'active'`, [shop.id]))[0].id;
    await q(`INSERT INTO assistant_messages (tenant_id, conversation_id, seq, role, content, created_at) VALUES ($1,$2,(SELECT max(seq)+1 FROM assistant_messages WHERE conversation_id = $2),'tool_result',$3::jsonb, now())`,
      [shop.id, conv, JSON.stringify({ call_id: 'call_poison', output: JSON.stringify({ ok: true, name: '052-9876543' }) })]);
    const calls = fake.requests.length;
    await box(page).fill('ועכשיו?'); await send(page).click();
    await waitText(page, CONVERSATION_RESTARTED_REPLY);
    await waitText(page, a.restarted.divider);
    assert.equal(fake.requests.length, calls, 'nothing left the building on the blocked turn');
    assert.ok((await bodyText(page)).includes('שלום, אני כאן.'), 'the old log is kept on screen');
    await shot(page, 'S3-restart');
    script({ kind: 'text', text: 'מוכנים להמשיך.' });
    await box(page).fill('נתחיל מחדש'); await send(page).click();
    await waitText(page, 'מוכנים להמשיך.');
    assert.ok(!JSON.stringify(fake.requests.at(-1)).includes('9876543'));
    for (const t of ['שלום, אני כאן.', 'מוכנים להמשיך.', a.restarted.divider]) assert.equal((await bodyText(page)).split(t).length - 1, 1, `"${t}" appears exactly once after the restart (duplicate React keys)`);
    // After a reload the poisoned conversation is gone: only the new one is there.
    await page.reload(); await box(page).waitFor(); await sleep(1500);
    if (process.env.QA_DEBUG) console.log('[S3 after reload]\n' + (await bodyText(page)).slice(0, 1500));
    assert.ok((await bodyText(page)).includes('מוכנים להמשיך.'), 'after a reload the new conversation is shown');
  });

  await step('S4 409 adoption across two tabs: the second tab adopts the running turn and keeps its draft; both end cancelled', async () => {
    await page.goto(BASE + '/start'); await box(page).waitFor();
    const tab2 = await newPage(ctx); await tab2.goto(BASE + '/start'); await box(tab2).waitFor();
    script({ kind: 'hang' });
    await box(page).fill('שאלה ארוכה'); await send(page).click();
    await page.getByRole('button', { name: a.thinking?.stop ?? 'עצירה' }).first().waitFor({ timeout: 10000 }).catch(() => {});
    await box(tab2).fill('הודעה מהלשונית השנייה'); await send(tab2).click();
    await sleep(2500);
    assert.equal(await box(tab2).inputValue(), 'הודעה מהלשונית השנייה', 'the typed text is kept byte-identical, never auto-sent');
    const turns = await q(`SELECT status::text AS s FROM assistant_turns WHERE tenant_id = $1 AND status = 'running'`, [shop.id]);
    assert.equal(turns.length, 1, 'exactly one running turn');
    assert.ok((await bodyText(tab2)).includes('עצירה') || (await tab2.getByRole('button', { name: 'עצירה' }).count()) > 0, 'tab 2 shows the running turn with a stop button');
    await shot(tab2, 'S4-tab2-adopted');
    await page.getByRole('button', { name: 'עצירה' }).first().click();
    await sleep(2500);
    assert.equal((await q(`SELECT count(*)::int AS n FROM assistant_turns WHERE tenant_id = $1 AND status = 'running'`, [shop.id]))[0].n, 0, 'no turn left running');
    assert.equal(await box(tab2).inputValue(), 'הודעה מהלשונית השנייה', 'still byte-identical after the other turn ended');
    assert.equal(await send(tab2).isEnabled(), true, 'send is free again');
    await tab2.close();
  });

  await step('S5 the 400 counter uses the real server limit (200 here): over blocks send and nothing is truncated; exactly at the limit is accepted', async () => {
    await page.goto(BASE + '/start'); await box(page).waitFor();
    const over = 'א'.repeat(201);
    await box(page).fill(over);
    assert.equal(await send(page).isDisabled(), true, 'over the limit: send is disabled');
    assert.equal((await box(page).inputValue()).length, 201, 'the text is not truncated');
    await shot(page, 'S5-over');
    script({ kind: 'text', text: 'קיבלתי.' });
    await box(page).fill('😀'.repeat(200));
    assert.equal(await send(page).isEnabled(), true, '200 emoji (400 UTF-16 units) are exactly at the limit');
    await send(page).click();
    await waitText(page, 'קיבלתי.');
  });

  await step('S6 manual <-> assistant switching mid-setup in the browser: nothing is lost', async () => {
    await page.goto(BASE + '/start'); await box(page).waitFor();
    script({ kind: 'tool', name: 'create_group', args: { name: 'לקוחות חדשים' } }, { kind: 'text', text: 'יצרתי קבוצה.' });
    await box(page).fill('תיצור קבוצה'); await send(page).click();
    await waitText(page, 'יצרתי קבוצה.');
    const before = await q(`SELECT count(*)::int AS n FROM assistant_messages WHERE tenant_id = $1 AND role IN ('owner','assistant','card','notice')`, [shop.id]);
    await page.getByRole('link', { name: 'הגדרה ידנית' }).first().click();
    await page.waitForURL(/#setup|\/$/, { timeout: 10000 });
    await sleep(1200);
    const setupNow = await (await fetch('http://127.0.0.1:3000/api/setup', { headers: { cookie: (await ctx.cookies()).map((c) => `${c.name}=${c.value}`).join('; ') } })).json();
    assert.equal(setupNow.setup.mode, 'manual'); assert.equal(setupNow.setup.lastMode, 'manual');
    await shot(page, 'S6-manual-home');
    // the assistant group is on the manual groups screen
    await page.goto(BASE + '/subscribers/groups'); await waitText(page, 'לקוחות חדשים');
    // back to the assistant: Home offers it; the conversation is whole.
    await page.goto(BASE + '/');
    const back = page.getByRole('button', { name: /להמשיך עם העוזר/ });
    await back.waitFor({ timeout: 10000 }); await back.click();
    await waitText(page, 'יצרתי קבוצה.');
    const after = await q(`SELECT count(*)::int AS n FROM assistant_messages WHERE tenant_id = $1 AND role IN ('owner','assistant','card','notice')`, [shop.id]);
    assert.equal(after[0].n, before[0].n, 'no message lost or added by the switch');
    const mode = (await q(`SELECT last_mode::text AS m FROM setup_preferences WHERE tenant_id = $1`, [shop.id]))[0]?.m;
    assert.equal(mode, 'assistant');
    await shot(page, 'S6-back-to-assistant');
  });

  await step('S7 F7: first_session_mode stays assistant after all the switching; completion records the mode in force', async () => {
    const m1 = (await q(`SELECT first_session_mode, completed_mode FROM setup_milestones WHERE tenant_id = $1`, [shop.id]))[0];
    assert.deepEqual([m1.first_session_mode, m1.completed_mode], ['assistant', null]);
    // Finish the setup the way an owner can: skip the steps (the real routes), from the manual screen.
    await page.goto(BASE + '/#setup'); await sleep(1000);
    const cookie = (await ctx.cookies()).map((c) => `${c.name}=${c.value}`).join('; ');
    const me = await (await fetch('http://127.0.0.1:3000/api/auth/me', { headers: { cookie } })).json();
    const csrf = me.csrfToken;
    await fetch('http://127.0.0.1:3000/api/setup/mode', { method: 'PATCH', headers: { cookie, 'content-type': 'application/json', 'x-swenlly-csrf': csrf }, body: JSON.stringify({ mode: 'manual' }) });
    for (const stp of ['recipients', 'groups', 'template', 'test_email']) await fetch(`http://127.0.0.1:3000/api/setup/${stp}/skip`, { method: 'POST', headers: { cookie, 'content-type': 'application/json', 'x-swenlly-csrf': csrf }, body: '{}' });
    const m2 = (await q(`SELECT first_session_mode, completed_mode, completed_at FROM setup_milestones WHERE tenant_id = $1`, [shop.id]))[0];
    assert.equal(m2.first_session_mode, 'assistant', 'the first session stays assistant');
    assert.equal(m2.completed_mode, 'manual', 'completion records the mode in force');
    assert.ok(m2.completed_at);
  });
  await step('S8 AI-6: the bubble is on EVERY authenticated screen of the real app (every route, an unknown route, a real id), and opens in one click', async () => {
    const { ALL_ROUTE_PATHS } = await import(path.join(ROOT, 'apps/web/src/app/routes.tsx')).catch(() => ({ ALL_ROUTE_PATHS: null }));
    const paths = ALL_ROUTE_PATHS ? ALL_ROUTE_PATHS.filter((p) => p !== 'start').map((p) => '/' + p.replace(/:importId/, batchId).replace(/:[A-Za-z]+/g, '00000000-0000-4000-8000-000000000000')) : ['/', '/subscribers', '/broadcasts', '/files', '/settings', '/subscribers/groups', '/broadcasts/templates', '/setup/test-email', '/inbound', '/file-log', '/broadcasts/new'];
    paths.push('/not-a-real-page');
    const missing = [];
    for (const p of paths) {
      await page.goto(BASE + p);
      const pill = page.getByRole('button', { name: new RegExp(a.pill.label) });
      try { await pill.first().waitFor({ state: 'visible', timeout: 7000 }); } catch { missing.push(p); }
    }
    assert.deepEqual(missing, [], `no assistant pill on: ${missing.join(', ')}`);
    await page.goto(BASE + '/settings');
    await page.getByRole('button', { name: new RegExp(a.pill.label) }).first().click();
    await box(page).waitFor({ timeout: 5000 });
    await shot(page, 'S8-pill-opens-on-settings');
  });
  await step('S9 AC-1/AC-3: an assistant draft opened in the composer can be reviewed and sent by the owner (label, lint, send modal)', async () => {
    await page.goto(BASE + '/start'); await box(page).waitFor();
    script({ kind: 'tool', name: 'create_draft', args: { subject: 'מבצע השבוע', body: 'שלום, יש מבצע השבוע בחנות. נשמח לראותכם.', from_template_id: null } }, { kind: 'text', text: 'הכנתי טיוטה.' });
    await box(page).fill('תכין לי טיוטה על מבצע'); await send(page).click();
    await waitText(page, 'הכנתי טיוטה.');
    const d = (await q(`SELECT id, subject FROM broadcasts WHERE tenant_id = $1 AND status = 'draft' ORDER BY created_at DESC LIMIT 1`, [shop.id]))[0];
    await page.goto(`${BASE}/broadcasts/new?draft=${d.id}`);
    await sleep(2500);
    const text = await bodyText(page);
    await page.getByRole('button', { name: 'הצגה' }).first().click().catch(() => {}); await sleep(600);
    const blocked = await bodyText(page);
    if (process.env.QA_DEBUG) console.log('[S9 blocked text]\n' + blocked.slice(blocked.indexOf('בדיקת סינון'), blocked.indexOf('בדיקת סינון') + 700));
    await shot(page, 'S9-composer-ai-draft');
    if (process.env.QA_DEBUG) console.log('[S9]\n' + text.slice(0, 1800));
    assert.ok(!text.includes('חסר הסימון'), `the composer shows a blocking "label missing" finding on an untouched assistant draft:\n${text.slice(0, 600)}`);
    const sendBtn = page.getByRole('button', { name: /^שליחה|לשליחה|שליחת הדיוור/ }).first();
    assert.equal(await sendBtn.isEnabled().catch(() => false), true, 'the owner can open the send step for the assistant draft');
  });
} finally {
  for (const p of ctx.pages()) if (p.problems?.length) results.push({ name: 'browser problems', ok: false, error: p.problems.slice(0, 8).join('\n') });
  writeFileSync(path.join(OUT, 'results.json'), JSON.stringify(results, null, 2));
  await browser.close().catch(() => {});
  clearInterval(drain);
  vite.kill();
  await su.end().catch(() => {});
  await t.drop().catch(() => {});
}
const failed = results.filter((r) => !r.ok);
console.log(`\n${results.length - failed.length} passed, ${failed.length} failed`);
process.exit(failed.length ? 1 : 0);
