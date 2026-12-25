/** Browser QA. Needs a running preview and Playwright on the machine:
    npm run build && npm run preview &   then   node scripts/qa.cjs [http://localhost:4173] */
const { chromium } = require('playwright')
const base = process.argv[2] || 'http://localhost:4173'
const tests = []
const test = (name, opt, f) => tests.push({ name, opt, f })
const soon = async (f, why) => { for (let i = 0; i < 30; i++) { if (await f()) return; await new Promise((r) => setTimeout(r, 50)) } throw new Error(why) } // hash navigation is asynchronous
const ok = (v, why) => { if (!v) throw new Error(why) }
const DESK = { w: 1440, h: 900 }, PHONE = { w: 390, h: 844, touch: true }

/* Every screen and state: no page errors, no sideways scroll, every control named, no native select */
const STATES = ['', 'subscribers', 'campaigns', 'import', 'showcase', ...['subscribers', 'campaigns', 'import'].flatMap((s) => ['loading', 'empty', 'error'].map((x) => `${s}?state=${x}`))]
for (const [w, h] of [[1440, 900], [1180, 800], [820, 1180], [390, 844], [340, 640]]) for (const s of STATES) test(`sound ${w} /${s}`, { w, h, touch: w < 900, hash: s }, async (p) => {
  const r = await p.evaluate(() => ({
    wide: document.documentElement.scrollWidth - innerWidth,
    out: [...document.querySelectorAll('.page *, .work *, dialog *')].filter((e) => { const b = e.getBoundingClientRect(); if (!b.width || e.closest('svg,.views,.visuallyHidden,.matrix,.sig,.mail,[hidden]')) return false; return b.right > innerWidth + 1 || b.left < -1 }).slice(0, 3).map((e) => e.outerHTML.slice(0, 90)),
    unnamed: [...document.querySelectorAll('button,input:not([type=file]),textarea')].filter((e) => e.offsetWidth && !(e.getAttribute('aria-label') || e.getAttribute('aria-labelledby') || e.textContent.trim() || e.labels?.length)).map((e) => e.outerHTML.slice(0, 90)),
    native: document.querySelectorAll('select').length,
  }))
  ok(r.wide <= 0, 'page scrolls sideways ' + r.wide); ok(!r.out.length, 'outside the window: ' + r.out); ok(!r.unnamed.length, 'unnamed: ' + r.unnamed); ok(!r.native, 'native select')
})

/* Subscribers */
test('search, filter, clear', { ...DESK, hash: 'subscribers' }, async (p) => {
  await p.locator('.search input').fill('cohen'); const n = await p.locator('.rowMain').count(); ok(n > 5 && n < 80, 'search ' + n)
  await p.locator('.search input').fill('אין כזה'); ok(await p.getByText('לא נמצאו מנויים').isVisible(), 'no result state'); await p.getByText('ניקוי החיפוש והסינון').click(); ok(await p.locator('.rowMain').count() >= 80, 'cleared')
  await p.locator('.filter').click(); await p.getByRole('radio', { name: 'סדנת צילום' }).check(); await p.keyboard.press('Escape'); ok(await p.locator('.filters .chip').count() === 1, 'chip')
  ok(await p.evaluate(() => document.activeElement.classList.contains('filter')), 'focus returns to the filter button')
})
test('bulk group and undoable removal', { ...DESK, hash: 'subscribers' }, async (p) => {
  const boxes = p.locator('.tr:not(.head) input[type=checkbox]'); await boxes.nth(1).click(); await boxes.nth(5).click({ modifiers: ['Shift'] }); ok((await p.locator('.bulk b').textContent()).startsWith('5'), 'shift range ' + await p.locator('.bulk b').textContent())
  await p.locator('.bulk button', { hasText: 'קבוצות' }).click(); await p.locator('.picker input:not([type=checkbox])').fill('קבוצת ניסיון'); await p.keyboard.press('Enter'); ok(await p.locator('.picker .check').count() === 5, 'group created'); await p.keyboard.press('Escape')
  await p.locator('.bulk button', { hasText: 'הסרה' }).click(); await p.locator('dialog .red').click(); ok((await p.locator('.views button').first().textContent()).includes('1,243'), 'removed'); await p.locator('.toast button').click(); ok((await p.locator('.views button').first().textContent()).includes('1,248'), 'undo')
})
test('detail: inline edit, address change returns to pending', { ...DESK, hash: 'subscribers' }, async (p) => {
  await p.locator('.rowMain').nth(2).click(); await p.locator('.who .inline').first().click(); await p.keyboard.type('שם חדש'); await p.keyboard.press('Enter'); ok((await p.locator('.who .inline').first().textContent()).includes('שם חדש'), 'name')
  await p.locator('.who .inline').nth(1).click(); await p.keyboard.type('bad'); await p.keyboard.press('Enter'); ok(await p.locator('.who .error').isVisible(), 'inline error'); await p.locator('.who input').fill('moved@example.com'); await p.keyboard.press('Enter'); await p.locator('dialog .dark').click()
  ok((await p.locator('.who .status').textContent()) === 'ממתין לאישור', 'pending'); await p.keyboard.press('Escape'); await soon(async () => !(await p.locator('.detail').count()), 'escape closes the panel')
})
test('typo note fixes an address', { ...DESK, hash: 'subscribers' }, async (p) => { await p.getByText('לבדיקה').click(); ok(await p.locator('.rowMain').count() === 2, 'two'); await p.locator('.rowMain').first().click(); await p.locator('.detail .note button').click(); ok((await p.locator('.who .inline').nth(1).textContent()).endsWith('@example.com'), 'fixed') })
test('add one: validation, then pending', { ...DESK, hash: 'subscribers' }, async (p) => {
  await p.locator('header .dark').click(); await p.keyboard.press('Enter'); await p.keyboard.type('new.person'); await p.keyboard.press('Enter'); ok(await p.locator('dialog .error').isVisible(), 'error'); await p.locator('dialog input').first().fill('new.person@example.com'); await p.keyboard.press('Enter')
  ok((await p.locator('.who .status').textContent()) === 'ממתין לאישור', 'pending'); ok((await p.locator('.views [aria-pressed=true]').textContent()).includes('32'), 'view moved to pending')
})
test('list keys and scrolling', { ...DESK, hash: 'subscribers' }, async (p) => {
  await p.locator('.rowMain').first().focus(); await p.keyboard.press('ArrowDown'); await p.keyboard.press('ArrowDown'); await p.keyboard.press('Enter'); await soon(async () => await p.locator('.tr.selected').count() === 1, 'opened'); ok(await p.evaluate(() => [...document.querySelectorAll('.rowMain')].indexOf(document.activeElement)) === 2, 'focus stays on the row')
  await p.locator('.scroll').evaluate((e) => { e.scrollTop = e.scrollHeight }); await p.waitForTimeout(300); ok(await p.locator('.rowMain').count() > 80, 'more rows')
})
test('state survives a reload; reset restores it', { ...DESK, hash: 'subscribers' }, async (p) => {
  await p.locator('.rowMain').first().hover(); await p.locator('.tr .dots').first().click(); await p.getByRole('menuitem', { name: 'הסרה מהרשימה' }).click(); await p.locator('dialog .red').click(); await p.reload(); await p.waitForTimeout(600); ok((await p.locator('.views button').first().textContent()).includes('1,247'), 'kept')
  await p.locator('.demo').click(); await p.getByText('איפוס נתוני ההדגמה').click(); await p.locator('dialog .red').click(); await p.waitForTimeout(500); ok((await p.locator('.views button').first().textContent()).includes('1,248'), 'reset')
})

/* Campaigns */
test('schedule, reschedule, cancel, undo', { ...DESK, hash: 'campaigns' }, async (p) => {
  await p.locator('.rowMain', { hasText: 'השקת סדנת צילום' }).click(); await p.locator('.art .bar button', { hasText: 'תזמון' }).click()
  await p.getByLabel('החודש הבא').click(); ok(await p.locator('.days button:disabled').count() >= 4, 'closed days'); await p.locator('.days button:not(:disabled)').nth(3).click()
  await p.locator('dialog .select').nth(1).click(); await p.keyboard.press('End'); await p.keyboard.press('Enter'); await p.locator('.planEnd .dark').click(); ok((await p.locator('.detail .status').first().textContent()) === 'מתוזמן', 'scheduled')
  await p.locator('.art .bar button', { hasText: 'ביטול התזמון' }).click(); ok((await p.locator('.detail .status').first().textContent()) === 'טיוטה', 'cancelled'); await p.locator('.toast button').click(); ok((await p.locator('.detail .status').first().textContent()) === 'מתוזמן', 'undone')
})
test('send now to completion', { ...DESK, hash: 'campaigns', time: '2026-12-23T10:00:00' }, async (p) => {
  await p.locator('.rowMain', { hasText: 'ברוכים הבאים' }).click(); await p.locator('.art .bar .dark').click(); await p.locator('dialog .select').click(); await p.keyboard.press('ArrowDown'); await p.keyboard.press('Enter'); await p.locator('.planEnd .dark').click(); ok((await p.locator('.detail .status').first().textContent()) === 'בשליחה', 'sending')
  for (let i = 0; i < 14; i++) await p.clock.runFor(700); ok((await p.locator('.detail .status').first().textContent()) === 'נשלח', 'sent'); ok(await p.locator('.figures dd').count() === 5, 'results')
})
test('sending is closed on Shabbat', { ...DESK, hash: 'campaigns', time: '2026-12-26T11:00:00' }, async (p) => { await p.locator('.rowMain', { hasText: 'ברוכים הבאים' }).click(); await p.locator('.art .bar .dark').click(); ok(await p.locator('.blockedNow').isVisible(), 'explained'); await p.getByText('בחירת מועד').click(); ok(await p.locator('.calendar').isVisible(), 'planner') })
test('duplicate, edit, delete, archive, search', { ...DESK, hash: 'campaigns' }, async (p) => {
  await p.locator('.rowMain', { hasText: 'ניוזלטר נובמבר' }).click(); await p.getByLabel('העברה לארכיון').click(); ok((await p.locator('.views button').last().textContent()).includes('3'), 'archived')
  await p.getByLabel('שכפול').click(); ok(await p.locator('.mail').getByText('הרקע כבר אצלכם.').isVisible(), 'copy opens in the workspace')
  await p.locator('.actions button', { hasText: 'דיוורים' }).click(); await p.locator('.search input').fill('עותק'); ok(await p.locator('.rowMain').count() === 1, 'listed as draft')
  await p.locator('.rowMain').click(); await p.getByLabel('מחיקת הטיוטה').click(); await p.locator('dialog .red').click(); ok(await p.getByText('לא נמצאו דיוורים').isVisible(), 'deleted')
})
test('a link in a draft raises the filter warning', { ...DESK, hash: '' }, async (p) => {
  await p.evaluate(() => localStorage.setItem('laiby.workspace.v1', JSON.stringify([{ id: 0, day: 'היום', title: 'טיוטה עם קישור', versions: [['נושא', 'כותרת', 'טקסט', 'סיום']], msgs: ['א', 'ב'], blocks: [{ type: 'subject', text: 'נושא' }, { type: 'button', text: 'לאתר', url: 'https://example.com' }] }])))
  await p.goto(base + '/#/campaigns'); await p.reload(); await p.locator('.rowMain', { hasText: 'טיוטה עם קישור' }).click(); ok(await p.locator('.detail .warnings').getByText('כפתור שמוביל לאתר חיצוני').isVisible(), 'warning')
})

/* Import */
const sample = async (p) => { await p.getByText('ניסיון עם רשימה').click(); await p.locator('.stepBar .dark').click() }
test('import: fix, confirm, run, result', { ...DESK, hash: 'import' }, async (p) => {
  await sample(p); await p.locator('.note .link').click(); ok(await p.locator('.fixRow').count() === 4, 'suggestions applied'); await p.locator('.fixRow input').first().fill('contact137@example.com'); await p.keyboard.press('Enter'); ok(await p.locator('.fixRow').count() === 3, 'fixed by hand')
  await p.getByLabel('הסרת שורה 58').click(); ok(await p.locator('.fixRow').count() === 2, 'dropped'); await p.locator('.toast button').click(); ok(await p.locator('.fixRow').count() === 3, 'undo')
  await p.locator('.stepBar .dark').click(); await p.locator('.stepBar .dark').click(); ok(await p.locator('.confirm .error').isVisible(), 'source is required'); await p.getByRole('radio').nth(1).check(); await p.getByRole('checkbox').check()
  await p.locator('.select').click(); await p.keyboard.press('End'); await p.keyboard.press('Enter'); await p.keyboard.type('כנס חורף'); await p.keyboard.press('Enter'); await p.locator('.stepBar .dark').click(); await p.getByRole('button', { name: 'לרשימת הממתינים' }).click({ timeout: 9000 })
  ok((await p.locator('.views [aria-pressed=true]').textContent()).includes('212'), 'pending count ' + await p.locator('.views [aria-pressed=true]').textContent()); ok((await p.locator('.views button').first().textContent()).includes('1,248'), 'active unchanged')
})
test('import: interruption and reload', { ...DESK, hash: 'import?fail' }, async (p) => {
  await sample(p); await p.locator('.stepBar .dark').click(); await p.getByRole('radio').nth(0).check(); await p.getByRole('checkbox').check(); await p.locator('.stepBar .dark').click(); await p.getByText('החיבור נקטע').waitFor({ timeout: 9000 }); await p.reload(); await p.waitForTimeout(500); await p.getByText('המשך הייבוא').click(); await p.waitForTimeout(400); await p.getByText('השהיה').click(); ok(await p.getByText('הייבוא מושהה').isVisible(), 'paused'); await p.getByText('המשך הייבוא').click(); await p.getByRole('button', { name: 'לרשימת הממתינים' }).waitFor({ timeout: 9000 })
})
test('import: real files and paste', { ...DESK, hash: 'import' }, async (p) => {
  const file = (name, body) => p.locator('input[type=file]').setInputFiles({ name, mimeType: 'text/csv', buffer: Buffer.from(body) })
  await file('ריק.csv', ''); ok(await p.getByText('הקובץ ריק').isVisible(), 'empty'); await file('a.pdf', 'x'); ok(await p.locator('.dropError').isVisible(), 'type'); await file('רשימה.csv', 'שם;מייל\nדנה לוי;dana.levi@example.com\n'); ok(await p.locator('.columns > div').count() === 2, 'columns')
  await p.locator('.steps button').first().click(); await p.getByText('הדבקת רשימה').click(); await p.locator('.pasteBox').fill('דנה <dana2@example.com>\nשרה <sara2@example.com>'); await p.getByText('בדיקת הרשימה').click(); await p.locator('.stepBar .dark').click(); ok(await p.getByText('הרשימה מוכנה').isVisible(), 'ready')
})

/* Phone, by touch */
test('phone: panel opens over the list, back returns', { ...PHONE, hash: 'subscribers' }, async (p) => { await p.locator('.rowMain').nth(1).tap(); ok(await p.locator('.detail').isVisible() && !(await p.locator('.page').isVisible()), 'panel'); await p.goBack(); await soon(() => p.locator('.page').isVisible(), 'browser back'); await p.getByLabel('היסטוריית שיחות').tap(); await p.locator('.overlay button', { hasText: 'דיוורים' }).tap(); await soon(async () => await p.locator('.mails').isVisible() && !(await p.locator('.overlay').count()), 'menu') })
test('phone: touch targets', { ...PHONE, hash: 'subscribers' }, async (p) => { const small = await p.evaluate(() => [...document.querySelectorAll('.page button')].filter((e) => { const r = e.getBoundingClientRect(); return r.width && (r.height < 30 || r.width < 28) && !e.matches('.rowMain,.sort') }).map((e) => e.outerHTML.slice(0, 80) + e.offsetHeight)); ok(!small.length, small.slice(0, 3).join('\n')) })

/* Workspace with real motion */
test('workspace: write, pause, refine, resume, undo', { ...DESK, hash: '' }, async (p) => {
  await p.locator('.composer textarea').fill('כתבי הזמנה לסדנת צילום'); await p.keyboard.press('Enter'); await p.locator('.stopline button').click(); await p.locator('.resumeBox textarea').fill('קצרי את המייל'); await p.getByText('המשך יצירה').click(); await p.locator('.art .mail').waitFor({ timeout: 9000 }); await p.waitForTimeout(3500)
  const text = () => p.locator('.art .u-text').textContent(), a = await text(); await p.getByLabel('עריכת תוכן').click(); await p.locator('.art .u-text .rich').click(); await p.keyboard.press('End'); await p.keyboard.type(' תוספת'); ok((await text()).includes('תוספת'), 'typed'); await p.getByLabel('ביטול עריכה').click(); ok((await text()) === a, 'undo'); await p.getByLabel('ביצוע חוזר').click(); ok((await text()).includes('תוספת'), 'redo')
  await p.locator('.art .u-cover').click(); const before = await p.locator('.art .unit').count(); await p.locator('.localTools').getByLabel('שכפול').click(); ok(await p.locator('.art .unit').count() === before + 1, 'duplicate'); await p.keyboard.press('Control+z')
})
test('workspace: every icon button has a tooltip', { ...DESK, hash: '' }, async (p) => { await p.locator('.hist button').first().click(); await p.getByLabel('שליחת טסט').hover(); await p.waitForTimeout(700); ok(await p.locator('#laibyHint').isVisible(), 'tooltip'); ok(!(await p.locator('button svg').evaluateAll((l) => l.map((e) => e.closest('button')).filter((b) => !b.textContent.trim() && !b.dataset.tip && !b.matches('.send')).length)), 'without tip') })
test('search dialog by keyboard', { ...DESK, hash: 'subscribers' }, async (p) => { await p.keyboard.press('Control+k'); await p.keyboard.type('ניוזלטר'); await p.keyboard.press('Enter'); await p.waitForTimeout(300); ok(await p.locator('.art .mail').isVisible(), 'opened from another screen') })

;(async () => {
  const only = process.argv[3], list = tests.filter((t) => !only || t.name.includes(only)), b = await chromium.launch(), bad = []
  const work = async () => { for (let t; (t = list.shift());) {
    const c = await b.newContext({ viewport: { width: t.opt.w, height: t.opt.h }, hasTouch: !!t.opt.touch, locale: 'he-IL', timezoneId: 'Asia/Jerusalem' }), p = await c.newPage(), errors = []
    p.setDefaultTimeout(4000); p.on('pageerror', (e) => errors.push(e.message)); p.on('console', (m) => m.type() === 'error' && errors.push(m.text()))
    try { if (t.opt.time) await p.clock.install({ time: new Date(t.opt.time + '+02:00') }); await p.goto(base + '/#/' + (t.opt.hash ?? '')); if (t.opt.time) await p.clock.runFor(900); else await p.waitForTimeout(600); await t.f(p); if (errors.length) throw new Error('console: ' + errors[0]) }
    catch (e) { bad.push(t.name); console.log('FAIL', t.name, '\n    ', e.message.split('\n').slice(0, 4).join(' ').slice(0, 420)) }
    await c.close()
  } }
  const total = list.length; await Promise.all(Array.from({ length: 5 }, work)); await b.close()
  console.log(`${total - bad.length} of ${total} passed`); process.exit(bad.length ? 1 : 0)
})()
