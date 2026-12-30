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
const STATES = ['', 'home', 'templates', 'write/0', 'subscribers', 'campaigns', 'groups', 'groups/all', 'groups/g2', 'files', 'files/f1', 'domain', 'import', 'team', 'team/u3', 'account', 'activity', 'trash', 'corrections', 'tickets', 'tickets/t1', 'tickets/t2', 'privacy', 'accessibility', 'welcome', 'pricing', 'plan', 'businesses', 'businesses/b1', 'businesses/b2', 'activity?as=staff', 'trash?as=viewer', 'home?as=viewer', 'subscribers/s1?as=viewer', 'groups/g2?as=viewer', 'campaigns?as=staff', 'showcase', ...['home', 'templates', 'subscribers', 'campaigns', 'groups', 'files', 'domain', 'import'].flatMap((s) => ['loading', 'empty', 'error'].map((x) => `${s}?state=${x}`))]
for (const [w, h] of [[1440, 900], [1180, 800], [820, 1180], [390, 844], [340, 640]]) for (const s of STATES) test(`sound ${w} /${s}`, { w, h, touch: w < 900, hash: s }, async (p) => {
  const r = await p.evaluate(() => ({
    wide: document.documentElement.scrollWidth - innerWidth,
    out: [...document.querySelectorAll('.page *, .work *, dialog *')].filter((e) => { const b = e.getBoundingClientRect(); if (!b.width || e.closest('svg,.views,.visuallyHidden,.matrix,.sig,.mail,[hidden]')) return false; return b.right > innerWidth + 1 || b.left < -1 }).slice(0, 3).map((e) => e.outerHTML.slice(0, 90)),
    unnamed: [...document.querySelectorAll('button,input:not([type=file]),textarea')].filter((e) => e.offsetWidth && !(e.getAttribute('aria-label') || e.getAttribute('aria-labelledby') || e.textContent.trim() || e.labels?.length)).map((e) => e.outerHTML.slice(0, 90)),
    native: document.querySelectorAll('select').length,
  }))
  ok(r.wide <= 0, 'page scrolls sideways ' + r.wide); ok(!r.out.length, 'outside the window: ' + r.out); ok(!r.unnamed.length, 'unnamed: ' + r.unnamed); ok(!r.native, 'native select')
})

const search = async (p, text) => { if (!(await p.locator('.listTools .search').count())) await p.getByLabel('חיפוש', { exact: true }).click(); await p.locator('.listTools .search input').fill(text) }

/* Groups and joining */
const setMail = async (p, subject, text) => { await p.getByLabel('שורת הנושא').fill(subject); if (text) await p.getByLabel('תוכן המייל').fill(text); await p.locator('.replyHead h3').click() }
test('groups: a join shows up live, everywhere', { ...DESK, hash: 'groups/g2' }, async (p) => {
  await p.locator('.bar .dark').click(); await p.locator('.recent .arrived').waitFor(); ok(await p.locator('.turn .run').count() === 1, 'the line runs'); const t = await p.locator('.toast').textContent(); ok(t.includes('מנוי חדש') && !t.includes('undefined'), t)
  ok((await p.locator('.joins .tr.selected .cCount').textContent()) === '332', 'group count'); ok((await p.locator('.joins .tr:not(.head)').first().textContent()).includes('1,249'), 'total')
  await p.locator('.toast button').click(); await p.locator('.who .status').waitFor(); ok((await p.locator('.trail').textContent()).includes('אשמח להצטרף'), 'the words are the proof')
})
test('groups: the reply is edited in place, with undo and a fixed way out', { ...DESK, hash: 'groups/g2' }, async (p) => {
  const was = await p.getByLabel('שורת הנושא').inputValue(); await setMail(p, 'נושא חדש'); await p.getByText('מייל ההצטרפות נשמר').waitFor(); ok((await DB(p)).groups.find((g) => g.id === 'g2').join.subject === 'נושא חדש', 'saved'); await p.locator('.toast button').click(); await soon(async () => await p.getByLabel('שורת הנושא').inputValue() === was, 'undone')
  await setMail(p, ''); ok(await p.locator('.replyTools .error').isVisible(), 'an empty subject is explained'); ok((await DB(p)).groups.find((g) => g.id === 'g2').join.subject === was, 'and not saved')
  await setMail(p, was); await p.getByRole('button', { name: 'תצוגה' }).click(); ok((await p.locator('.replyMail .replyText').textContent()).includes('שלום מרים,'), 'preview fills the name'); await p.getByRole('button', { name: 'עריכה', exact: true }).click(); await p.getByLabel('תוכן המייל').fill('נשמר גם בסגירה'); await p.keyboard.press('Escape'); await soon(async () => (await DB(p)).groups.find((g) => g.id === 'g2').join.text === 'נשמר גם בסגירה', 'closing the panel saves'); await p.goto(base + '/#/groups/g2'); await p.getByLabel('תוכן המייל').waitFor(); ok((await p.locator('.replyMail footer').textContent()).includes('להסרה מהרשימה השיבו'), 'way out')
})
test('groups: new, own address, taken address, delete and undo', { ...DESK, hash: 'groups' }, async (p) => {
  await p.getByRole('button', { name: 'קבוצה חדשה' }).click(); await p.keyboard.type('סדנת צילום'); await p.keyboard.press('Enter'); ok(await p.locator('dialog .error').isVisible(), 'duplicate name'); await p.locator('dialog input').fill('כנס חורף'); await p.keyboard.press('Enter'); await p.locator('.detail .addressLine').waitFor()
  await p.locator('.addressLine .inline').click(); await p.locator('.addressLine input').fill('sadna'); await p.keyboard.press('Enter'); ok(await p.locator('.addressLine .error').isVisible(), 'taken'); await p.locator('.addressLine input').fill('kenes'); await p.keyboard.press('Enter'); await soon(async () => (await p.locator('.joins .tr.selected').textContent()).includes('egoz.kenes@'), 'address in the list')
  await p.getByLabel('מחיקת הקבוצה').click(); await soon(async () => await p.locator('.joins .tr:not(.head)').count() === 5, 'deleted'); await p.locator('.toast button').click(); ok(await p.locator('.joins .tr:not(.head)').count() === 6, 'restored')
})
test('groups: an unverified sender waits for one click', { ...DESK, hash: 'groups' }, async (p) => { await p.getByRole('button', { name: 'לבדיקה' }).click(); await p.locator('.heldList .line').click(); ok((await DB(p)).held.length === 0, 'handled'); ok(await p.getByText('אין פניות שמחכות').isVisible(), 'said so'); await p.keyboard.press('Escape'); ok((await p.locator('.joins .tr:not(.head)').first().textContent()).includes('1,249'), 'joined') })

/* The homepage and the packages */
test('homepage: the price follows the size and the term, and a large list is asked about', { ...DESK, hash: 'pricing' }, async (p) => {
  const lead = p.locator('.plan.lead'); ok((await lead.locator('.cost').textContent()).includes('₪44.10'), 'yearly ' + await lead.locator('.cost').textContent()); await p.getByRole('button', { name: 'חודשי' }).click(); ok((await lead.locator('.cost').textContent()).includes('₪49'), 'monthly')
  const size = p.getByRole('slider'); await size.focus(); await p.keyboard.press('ArrowUp'); ok((await lead.locator('.cost').textContent()).includes('₪79'), 'next size'); ok((await size.getAttribute('aria-valuetext')) === 'עד 1,000', 'said in words'); await p.keyboard.press('End'); ok(await p.getByRole('button', { name: 'כתבו לנו' }).count() === 2, 'a large list'); ok(await p.locator('.plan', { hasText: '₪0' }).count() === 1, 'free stays')
  await p.getByRole('button', { name: 'איך משלמים?' }).click(); ok(await p.getByText('עוד לא מחובר').isVisible(), 'honest about paying'); ok(await p.locator('.site .dark:visible').count() <= 1, 'one dark button')
})
test('plan: what is used, and a request that is honest in the demo', { ...DESK, hash: 'home' }, async (p) => {
  await p.locator('.meButton').click(); await p.getByRole('menuitem', { name: 'מסלול' }).click(); await p.locator('.usage').waitFor(); ok((await p.locator('.usage').textContent()).includes('1,248'), 'people'); ok(await p.getByRole('button', { name: 'המסלול הנוכחי' }).isDisabled(), 'the current one'); await p.locator('.plan').first().getByRole('button').click()
  ok((await p.locator('dialog').textContent()).includes('כולל מע״מ'), 'the price is said'); await p.locator('dialog .dark').click(); ok((await p.locator('.toast').textContent()).includes('הדגמה'), 'nothing pretends')
})
test('businesses: the founder sets a package', { ...DESK, hash: 'businesses/b2' }, async (p) => {
  await p.locator('.detail .select').click(); await p.keyboard.type('מקצועי, עד 2,500'); await p.keyboard.press('Enter'); await p.locator('dialog .dark').click(); await soon(async () => (await p.locator('.detail .select').textContent()).includes('מקצועי, עד 2,500'), 'changed')
})

/* Subscribers */
test('search, filter, clear', { ...DESK, hash: 'subscribers' }, async (p) => {
  await search(p, 'cohen'); const n = await p.locator('.rowMain').count(); ok(n > 5 && n < 80, 'search ' + n)
  await search(p, 'אין כזה'); ok(await p.getByText('לא נמצאו מנויים').isVisible(), 'no result state'); await p.getByText('ניקוי החיפוש והסינון').click(); ok(await p.locator('.rowMain').count() >= 12, 'cleared')
  await p.locator('.filter').click(); await p.getByRole('radio', { name: 'סדנת צילום' }).check(); await p.keyboard.press('Escape'); ok(await p.locator('.listTools .chip').count() === 1, 'chip')
  ok(await p.evaluate(() => document.activeElement.classList.contains('filter')), 'focus returns to the filter button')
})
test('bulk group and undoable removal', { ...DESK, hash: 'subscribers' }, async (p) => {
  const boxes = p.locator('.tr:not(.head) input[type=checkbox]'); await boxes.nth(1).click(); await boxes.nth(5).click({ modifiers: ['Shift'] }); ok((await p.locator('.bulk b').textContent()).startsWith('5'), 'shift range ' + await p.locator('.bulk b').textContent())
  await p.locator('.bulk button', { hasText: 'קבוצות' }).click(); await p.locator('.picker input:not([type=checkbox])').fill('קבוצת ניסיון'); await p.keyboard.press('Enter'); ok(await p.locator('.picker .check').count() === 5, 'group created'); await p.keyboard.press('Escape')
  await p.locator('.bulk button', { hasText: 'הסרה' }).click(); ok((await p.locator('.views button').first().textContent()).includes('1,243'), 'removed'); await p.locator('.toast button').click(); ok((await p.locator('.views button').first().textContent()).includes('1,248'), 'undo')
})
test('detail: inline edit, address change keeps the person active', { ...DESK, hash: 'subscribers' }, async (p) => {
  await p.locator('.rowMain').nth(2).click(); await p.locator('.who .inline').first().click(); await p.keyboard.type('שם חדש'); await p.keyboard.press('Enter'); ok((await p.locator('.who .inline').first().textContent()).includes('שם חדש'), 'name')
  await p.locator('.who .inline').nth(1).click(); await p.keyboard.type('bad'); await p.keyboard.press('Enter'); ok(await p.locator('.who .error').isVisible(), 'inline error'); await p.locator('.who input:not([type=file])').fill('moved@example.com'); await p.keyboard.press('Enter'); await p.locator('.toast').waitFor()
  ok((await p.locator('.who .status').textContent()) === 'פעיל', 'active'); /* A tooltip that is open takes the first Escape. */ await p.waitForTimeout(700); if (await p.locator('.tip:visible, [role=tooltip]:visible').count()) await p.keyboard.press('Escape'); await p.keyboard.press('Escape'); await soon(async () => !(await p.locator('.detail').count()), 'escape closes the panel')
})
test('typo note fixes an address', { ...DESK, hash: 'subscribers' }, async (p) => { await p.getByText('לבדיקה').click(); ok(await p.locator('.rowMain').count() === 2, 'two'); await p.locator('.rowMain').first().click(); await p.locator('.detail .note button').click(); ok((await p.locator('.who .inline').nth(1).textContent()).endsWith('@example.com'), 'fixed') })
test('add one: validation, then on the list', { ...DESK, hash: 'subscribers' }, async (p) => {
  await p.locator('header .dark').click(); await p.keyboard.press('Enter'); await p.keyboard.type('new.person'); await p.keyboard.press('Enter'); ok(await p.locator('dialog .error').isVisible(), 'error'); await p.locator('dialog input').first().fill('new.person@example.com'); await p.keyboard.press('Enter')
  ok((await p.locator('.who .status').textContent()) === 'פעיל', 'active'); ok((await p.locator('.views [aria-pressed=true]').textContent()).includes('1,249'), 'counted')
})
test('list keys and scrolling', { ...DESK, hash: 'subscribers' }, async (p) => {
  await p.locator('.rowMain').first().focus(); await p.keyboard.press('ArrowDown'); await p.keyboard.press('ArrowDown'); await p.keyboard.press('Enter'); await soon(async () => await p.locator('.tr.selected').count() === 1, 'opened'); ok(await p.evaluate(() => [...document.querySelectorAll('.rowMain')].indexOf(document.activeElement)) === 2, 'focus stays on the row')
  await p.getByLabel('כיווץ הכול').click(); ok(await p.locator('.rowMain').count() === 0, 'all closed'); await p.getByLabel('הרחבת הכול').click(); ok(await p.locator('.rowMain').count() === 80, 'first step'); await p.locator('.scroll').evaluate((e) => { e.scrollTop = e.scrollHeight }); await soon(async () => await p.locator('.rowMain').count() > 80, 'more rows')
})
test('state survives a reload; reset restores it', { ...DESK, hash: 'subscribers' }, async (p) => {
  await p.locator('.rowMain').first().hover(); await p.locator('.tr .dots').first().click(); await p.getByRole('menuitem', { name: 'הסרה מהרשימה' }).click(); await p.reload(); await p.waitForTimeout(600); ok((await p.locator('.views button').first().textContent()).includes('1,247'), 'kept')
  await p.locator('.demo').click(); await p.getByText('איפוס נתוני ההדגמה').click(); await p.locator('dialog .red').click(); await p.waitForTimeout(500); ok((await p.locator('.views button').first().textContent()).includes('1,248'), 'reset')
})

test('groups fold, sort and select', { ...DESK, hash: 'subscribers' }, async (p) => {
  const heads = p.locator('.table .foldHead'), first = heads.first(); ok(await first.getAttribute('aria-expanded') === 'true', 'first open'); await first.focus(); await p.keyboard.press('Enter'); ok(await first.getAttribute('aria-expanded') === 'false', 'closed by key')
  await p.locator('.rail').count(); await p.goto(base + '/#/campaigns'); await p.locator('.mails').waitFor(); await p.goto(base + '/#/subscribers'); await p.locator('.people').waitFor(); ok(await first.getAttribute('aria-expanded') === 'false', 'remembered'); await first.click()
  const n = Number((await first.locator('small').textContent()).replace(',', '')); await p.locator('.head input').first().click(); ok((await p.locator('.bulk b').textContent()).startsWith(n + ' '), 'whole group'); await p.locator('.bulk').getByText('בחירת כל').click(); ok((await p.locator('.bulk b').textContent()).startsWith('1,248'), 'everyone'); await p.getByLabel('ביטול הבחירה').click()
  await p.getByLabel('מיון', { exact: true }).click(); await p.getByRole('menuitem', { name: 'שם, א עד ת' }).click(); ok((await first.locator('span').textContent()).length === 1, 'grouped by letter')
})
test('search folds back to an icon', { ...DESK, hash: 'subscribers' }, async (p) => { await search(p, ''); await p.keyboard.press('Escape'); await p.waitForTimeout(80); ok(!(await p.locator('.listTools .search').count()) && await p.evaluate(() => document.activeElement.getAttribute('aria-label')) === 'חיפוש', 'icon has focus') })
test('range selection skips closed groups', { ...DESK, hash: 'subscribers' }, async (p) => {
  await p.locator('.views button', { hasText: 'הוסרו' }).click(); await p.getByLabel('כיווץ הכול').click(); const h = p.locator('.table .foldHead'); ok(await h.count() > 3, 'groups'); await h.nth(0).click(); await h.nth(2).click(); const total = await p.locator('.tr:not(.head)').count(), box = p.locator('.tr:not(.head) input[type=checkbox]'); await box.first().click(); await box.last().click({ modifiers: ['Shift'] }); ok((await p.locator('.bulk b').textContent()).startsWith(total + ' '), 'only visible people')
})
test('campaigns: audience filter and folds', { ...DESK, hash: 'campaigns' }, async (p) => {
  await p.locator('.table .foldHead').first().click(); ok(await p.locator('.table .fold.open').count() === 2, 'closed'); await p.getByLabel('סינון', { exact: true }).click(); await p.getByRole('radio', { name: 'סדנת צילום' }).check(); await p.keyboard.press('Escape'); ok(await p.locator('.rowMain').count() === 2, 'filtered, all open ' + await p.locator('.rowMain').count()); await p.locator('.listTools .chip button').click(); ok(await p.locator('.table .fold.open').count() === 2, 'folds kept')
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
  for (let i = 0; i < 14; i++) await p.clock.runFor(700); ok((await p.locator('.detail .status').first().textContent()) === 'נשלח', 'sent'); ok(await p.locator('.report .figures dd').count() === 4, 'results')
})
test('the next send leads the list, with the mail itself', { ...DESK, hash: 'campaigns' }, async (p) => {
  const next = p.locator('.nextUp'); ok((await next.innerText()).includes('תזכורת לנרשמים'), 'earliest'); await soon(async () => await next.locator('.poster').count() === 1, 'the real mail'); await next.getByRole('button').click(); await soon(() => p.locator('.detail').isVisible(), 'opens')
  await search(p, 'ניוזלטר'); ok(await next.count() === 0, 'steps aside for a search')
})
test('results are compared with earlier mails, and each bar opens its mail', { ...DESK, hash: 'campaigns' }, async (p) => {
  await p.locator('.rowMain', { hasText: 'ניוזלטר נובמבר' }).click(); const bars = p.locator('.bars button'); await soon(async () => await bars.count() === 5, 'bars'); ok(await bars.last().getAttribute('aria-current') === 'true', 'this one is last')
  await bars.nth(3).click(); await soon(async () => (await p.locator('.detail header b').first().textContent()) === 'ניוזלטר אוקטובר', 'opened')
})
test('the growth line can be read with the keyboard', { ...DESK, hash: 'subscribers' }, async (p) => { const line = p.locator('.trend [role=slider]'); await line.focus(); await p.keyboard.press('ArrowLeft'); ok((await line.getAttribute('aria-valuetext')).startsWith('נובמבר'), 'month'); ok(await p.locator('.trend .read').isVisible(), 'value'); await search(p, 'cohen'); ok(await line.count() === 0, 'steps aside') })
test('sending is closed on Shabbat', { ...DESK, hash: 'campaigns', time: '2026-12-26T11:00:00' }, async (p) => { await p.locator('.rowMain', { hasText: 'ברוכים הבאים' }).click(); await p.locator('.art .bar .dark').click(); ok(await p.locator('.blockedNow').isVisible(), 'explained'); await p.getByText('בחירת מועד').click(); ok(await p.locator('.calendar').isVisible(), 'planner') })
test('duplicate, edit, delete, archive, search', { ...DESK, hash: 'campaigns' }, async (p) => {
  await p.locator('.rowMain', { hasText: 'ניוזלטר נובמבר' }).click(); await p.getByLabel('העברה לארכיון').click(); ok((await p.locator('.views button').last().textContent()).includes('3'), 'archived')
  await p.getByLabel('שכפול').click(); ok(await p.locator('.mail').getByText('הרקע כבר אצלכם.').isVisible(), 'copy opens in the editor')
  await p.locator('.places button', { hasText: 'דיוורים' }).click(); await search(p, 'עותק'); ok(await p.locator('.rowMain').count() === 1, 'listed as draft')
  await p.locator('.rowMain').click(); await p.getByLabel('מחיקת הטיוטה').click(); ok(await p.getByText('לא נמצאו דיוורים').isVisible(), 'deleted')
})
test('a link in a draft raises the filter warning', { ...DESK, hash: '' }, async (p) => {
  await p.evaluate(() => localStorage.setItem('laiby.workspace.v1', JSON.stringify([{ id: 0, day: 'היום', title: 'טיוטה עם קישור', versions: [['נושא', 'כותרת', 'טקסט', 'סיום']], msgs: ['א', 'ב'], blocks: [{ type: 'subject', text: 'נושא' }, { type: 'button', text: 'לאתר', url: 'https://example.com' }] }])))
  await p.goto(base + '/#/campaigns'); await p.reload(); await p.locator('.rowMain', { hasText: 'טיוטה עם קישור' }).click(); await soon(() => p.locator('.detail .warnings').getByText('כפתור שמוביל לאתר חיצוני').isVisible(), 'warning')
})

/* Import */
const sample = async (p) => { await p.getByText('ניסיון עם רשימה').click(); await p.locator('.stepBar .dark').click() }
test('import: fix, confirm, run, result', { ...DESK, hash: 'import' }, async (p) => {
  await sample(p); await p.locator('.note .link').click(); ok(await p.locator('.fixRow').count() === 4, 'suggestions applied'); await p.locator('.fixRow input').first().fill('contact137@example.com'); await p.keyboard.press('Enter'); ok(await p.locator('.fixRow').count() === 3, 'fixed by hand')
  await p.getByLabel('הסרת שורה 58').click(); ok(await p.locator('.fixRow').count() === 2, 'dropped'); await p.locator('.toast button').click(); ok(await p.locator('.fixRow').count() === 3, 'undo')
  await p.locator('.stepBar .dark').click(); await p.locator('.stepBar .dark').click(); ok(await p.locator('.confirm .error').isVisible(), 'source is required'); await p.getByRole('radio').nth(1).check(); await p.getByRole('checkbox').check()
  await p.locator('.select').click(); await p.keyboard.press('End'); await p.keyboard.press('Enter'); await p.keyboard.type('כנס חורף'); await p.keyboard.press('Enter'); await p.locator('.stepBar .dark').click(); await p.getByRole('heading', { name: /נוספו לרשימה/ }).waitFor({ timeout: 9000 }); await p.getByRole('button', { name: 'למנויים', exact: true }).click()
  await p.locator('.people').waitFor(); ok(/1,4\d\d/.test(await p.locator('.views button').first().textContent()), 'joined ' + await p.locator('.views button').first().textContent()); ok(await p.locator('.listTools .chip').count() === 1, 'shows the new group')
})
test('import: interruption and reload', { ...DESK, hash: 'import?fail' }, async (p) => {
  await sample(p); await p.locator('.stepBar .dark').click(); await p.getByRole('radio').nth(0).check(); await p.getByRole('checkbox').check(); await p.locator('.stepBar .dark').click(); await p.getByText('החיבור נקטע').waitFor({ timeout: 9000 }); await p.reload(); await p.waitForTimeout(500); await p.getByText('המשך הייבוא').click(); await p.waitForTimeout(400); await p.getByText('השהיה').click(); ok(await p.getByText('הייבוא מושהה').isVisible(), 'paused'); await p.getByText('המשך הייבוא').click(); await p.getByRole('button', { name: 'למנויים', exact: true }).waitFor({ timeout: 9000 })
})
test('import: real files and paste', { ...DESK, hash: 'import' }, async (p) => {
  const file = (name, body) => p.locator('input[type=file]').setInputFiles({ name, mimeType: 'text/csv', buffer: Buffer.from(body) })
  await file('ריק.csv', ''); await p.getByText('הקובץ ריק').waitFor(); await file('a.pdf', 'x'); await p.locator('.dropError', { hasNotText: 'הקובץ ריק' }).waitFor(); await file('רשימה.csv', 'שם;מייל\nדנה לוי;dana.levi@example.com\n'); await p.locator('.columns > div').first().waitFor(); ok(await p.locator('.columns > div').count() === 2, 'columns')
  await p.locator('.steps button').first().click(); await p.getByText('הדבקת רשימה').click(); await p.locator('.pasteBox').fill('דנה <dana2@example.com>\nשרה <sara2@example.com>'); await p.getByText('בדיקת הרשימה').click(); await p.locator('.stepBar .dark').click(); ok(await p.getByText('הרשימה מוכנה').isVisible(), 'ready')
})

/* Regressions found by the independent review */
const DB = (p) => p.evaluate(() => JSON.parse(localStorage.getItem('laiby.demo.v2')))
const WED = '2026-12-23T10:00:00', run = async (p, ms) => { for (let i = 0; i < ms; i += 700) await p.clock.runFor(700) }
test('review: overdue mail is held on Shabbat', { ...DESK, hash: 'campaigns', time: WED }, async (p) => {
  await p.locator('.demo').count(); await p.locator('.rowMain').first().click(); await p.getByLabel('העברה לארכיון').count()
  await p.evaluate(() => 0); await search(p, 'x'); await search(p, '')
  await p.clock.setFixedTime(new Date('2027-01-02T11:00:00+02:00')); await p.reload(); await p.clock.setFixedTime(new Date('2027-01-02T11:00:05+02:00')); await p.waitForTimeout(100); await p.clock.runFor(3000)
  const d = await DB(p); ok(!d.campaigns.some((c) => c.status === 'sending' || c.status === 'scheduled'), 'nothing goes out'); ok(d.campaigns.filter((c) => c.missed).length === 2, 'both held')
})
test('review: stale reschedule dialog cannot restart a send', { ...DESK, hash: 'campaigns', time: WED }, async (p) => {
  await p.locator('.rowMain', { hasText: 'תזכורת לנרשמים' }).click(); await p.locator('.art .bar .dark').click()
  await p.evaluate(() => { const k = 'laiby.demo.v2', d = JSON.parse(localStorage.getItem(k)); const c = d.campaigns.find((x) => x.id === 'd3'); c.at = new Date(Date.now() + 500).toISOString(); const v = JSON.stringify(d); localStorage.setItem(k, v); dispatchEvent(new StorageEvent('storage', { key: k, newValue: v })) })
  await run(p, 2100); ok(await p.locator('dialog').getByText('השליחה כבר התחילה').isVisible(), 'dialog explains')
})
test('review: Israel time decides, not the computer', { ...DESK, hash: 'campaigns', time: '2026-12-25T18:00:00', zone: 'America/New_York' }, async (p) => { await p.locator('.rowMain', { hasText: 'ברוכים הבאים' }).click(); await p.locator('.art .bar .dark').click(); ok(await p.locator('.blockedNow').isVisible(), 'closed') })
test('review: unsubscribe line always goes out, and no second draft', { ...DESK, hash: '', time: WED }, async (p) => {
  await p.locator('.hist button', { hasText: 'ברוכים הבאים' }).click(); await p.clock.runFor(500); await p.getByLabel('עריכת תוכן').click(); await p.locator('.art .u-footer').click(); await p.locator('.localTools').getByLabel('מחיקה').click(); await p.clock.runFor(700)
  await p.locator('.ways button').nth(1).click(); await p.clock.runFor(900); await p.locator('.places button', { hasText: 'דיוורים' }).click(); await p.clock.runFor(900); await p.locator('.rowMain', { hasText: 'ברוכים הבאים' }).click(); await p.locator('.art .bar .dark').click(); await p.locator('.planEnd .dark').click(); await run(p, 9000)
  const mine = (await DB(p)).campaigns.filter((c) => c.docId === 1); ok(mine.length === 1 && mine[0].status === 'sent', 'one campaign ' + JSON.stringify(mine.map((c) => c.status))); ok(mine[0].content.at(-1).text.includes('הסרה'), 'way out')
})
test('review: a scheduled mail protects its conversation and content', { ...DESK, hash: 'campaigns' }, async (p) => {
  await p.goto(base + '/#/'); const chat = p.locator('.hist button', { hasText: 'ניוזלטר דצמבר' }).first(); await chat.hover(); await chat.locator('xpath=..').getByLabel('אפשרויות שיחה').click(); await p.getByRole('menuitem', { name: 'מחיקה' }).click(); ok(await p.locator('dialog').getByText('הדיוור מתוזמן לשליחה').isVisible(), 'refused'); await p.keyboard.press('Escape'); await p.goto(base + '/#/campaigns')
  await p.locator('.rowMain', { hasText: 'ניוזלטר דצמבר' }).click(); await p.locator('.detail').getByLabel('עריכה', { exact: true }).click(); await p.locator('.art .u-text .rich').click(); await p.keyboard.type('חצי משפ'); ok(await p.locator('.mailState').getByText('לא נכנסו').isVisible(), 'workspace says so')
  await p.locator('.mailState').click(); await p.waitForTimeout(200); ok(!(await p.locator('.detail .mail').textContent()).includes('חצי משפ'), 'frozen'); await p.getByText('עדכון הדיוור').click(); ok((await p.locator('.detail .mail').textContent()).includes('חצי משפ'), 'updated on request')
})
test('review: undo during an import keeps the imported people', { ...DESK, hash: 'import' }, async (p) => {
  await sample(p); await p.locator('.note .link').click(); await p.locator('.stepBar .dark').click(); await p.getByRole('radio').nth(1).check(); await p.getByRole('checkbox').check(); await p.locator('.select').click(); await p.getByRole('option', { name: 'סדנת צילום' }).click(); await p.locator('.stepBar .dark').click()
  await p.locator('.places button', { hasText: 'מנויים' }).click(); await p.locator('.rowMain').nth(2).click(); await p.locator('.detail').getByLabel('הסרה מהרשימה').click(); await p.waitForTimeout(3000); await p.locator('.toast button').click(); await p.waitForTimeout(2500)
  const d = await DB(p); ok(d.subscribers.filter((s) => s.status === 'active').length === 1428, 'undone, and the imported people stayed'); ok(d.subscribers.filter((s) => s.source === 'import' && s.id.startsWith('i')).length === 180, 'imported ' + d.subscribers.filter((s) => s.id.startsWith('i')).length)
})
test('review: deleting a group leaves the audience unset, with undo', { ...DESK, hash: 'subscribers' }, async (p) => {
  await p.goto(base + '/#/groups/g2'); await p.getByLabel('מחיקת הקבוצה').click(); await p.locator('dialog .red').click(); let c = (await DB(p)).campaigns.find((x) => x.id === 'd3'); ok(c.status === 'draft' && c.audience === '', 'unset'); await p.keyboard.press('Escape'); await p.locator('.toast button').click(); c = (await DB(p)).campaigns.find((x) => x.id === 'd3'); ok(c.status === 'scheduled' && c.audience === 'g2', 'restored')
})
test('review: focus returns to the row; Back closes a dialog', { ...DESK, hash: 'subscribers' }, async (p) => {
  await p.locator('.rowMain').nth(3).click(); await p.locator('.detail').getByLabel('סגירת הפרטים').click(); await p.waitForTimeout(150); ok(await p.evaluate(() => [...document.querySelectorAll('.rowMain')].indexOf(document.activeElement)) === 3, 'row')
  await p.locator('.rowMain').nth(3).click(); await p.locator('.detail').getByLabel('הסרה מהרשימה').click(); await p.goBack(); await soon(async () => !(await p.locator('dialog[open]').count()), 'dialog closes')
})

/* Two ways to work */
test('the menus differ, and the switch keeps the open mail', { ...DESK, hash: '' }, async (p) => {
  ok(await p.locator('.hist').count() > 3 && !(await p.locator('.places, .laiby').count()), 'with Laiby: conversations'); await p.locator('.hist button', { hasText: 'ברוכים הבאים' }).click(); await p.locator('.ways button').nth(1).click(); await p.locator('.writing .mail').waitFor()
  ok(p.url().includes('write/1') && await p.locator('.places button').count() === 10 && !(await p.locator('.hist').count()), 'alone: the product'); ok(await p.locator('.writing .mail').getByText('נעים להכיר.').isVisible(), 'same mail')
  await p.locator('.ways button').first().click(); await p.locator('.chat .messages').waitFor(); ok(await p.locator('.art .mail').getByText('נעים להכיר.').isVisible() && !(await p.locator('.laiby').count()), 'and back')
  await p.goto(base + '/#/home'); for (const [t, sel] of [['דיוורים', '.mails'], ['מנויים', '.trend'], ['קבוצות', '.joins'], ['תבניות', '.choices'], ['ייבוא רשימה', '.dropzone, .drop'], ['סקירה', '.overview']]) { const b = p.locator('.places button', { hasText: t }); await b.click(); await p.locator(sel).first().waitFor({ timeout: 4000 }); ok(await b.getAttribute('aria-current') === 'page', t) }
})
test('the switch: icons with names, in the wide and the narrow menu', { ...DESK, hash: 'home' }, async (p) => {
  const on = () => p.locator('.ways button').evaluateAll((l) => l.map((b) => b.getAttribute('aria-pressed') + ' ' + b.getAttribute('aria-label') + b.textContent).join('|'))
  ok(await on() === 'false עבודה עם לייבי|true עבודה בעצמי', await on()); await p.getByLabel('כיווץ סרגל הצד').click(); await p.locator('.slim .ways button').first().click(); await p.locator('.composer').first().waitFor(); ok((await on()).startsWith('true'), 'with Laiby'); await p.locator('.slim .ways button').nth(1).click(); await p.locator('.slim .places').first().waitFor()
})
test('a message to support: from the menu and from Laiby, honest in the demo, words kept', { ...DESK, hash: 'home' }, async (p) => {
  await p.locator('.toSupport').click(); ok(await p.locator('dialog').getByText('זו הדגמה').isVisible() && await p.locator('dialog .dark').isDisabled(), 'does not pretend to send'); await p.locator('dialog textarea').fill('הייבוא נעצר'); await p.keyboard.press('Escape')
  await p.locator('.laibyKnob').click(); await p.locator('.laibyPanel textarea').fill('איך פונים לתמיכה?'); await p.keyboard.press('Enter'); await p.locator('.hers .link').click(); ok(await p.locator('dialog textarea').inputValue() === 'הייבוא נעצר', 'kept')
})
test('tickets: read, answer, honest in the demo, close and undo', { ...DESK, hash: 'home' }, async (p) => {
  const item = p.locator('.places button', { hasText: 'פניות לתמיכה' }); ok(await item.locator('.waits').textContent() === '2', 'the menu says how many wait'); await item.click(); await p.locator('.rowMain', { hasText: 'הייבוא נעצר' }).click(); const d = p.locator('.detail')
  await d.getByText('240 כתובות').waitFor(); await d.locator('.bar .dark').click(); ok(await d.locator('.answer .error').isVisible(), 'empty'); await d.locator('textarea').fill('תודה, זה תוקן'); await p.locator('.rowMain', { hasText: 'חיבור דומיין' }).click(); await d.getByText('לא ניתן לאמת').waitFor(); await p.locator('.rowMain', { hasText: 'הייבוא נעצר' }).click(); await d.getByText('240 כתובות').waitFor(); ok(await d.locator('textarea').inputValue() === 'תודה, זה תוקן', 'words kept')
  await d.locator('input[type=file]').setInputFiles([{ name: 'מדריך.pdf', mimeType: 'application/pdf', buffer: Buffer.from('x') }, { name: 'a.exe', mimeType: 'application/octet-stream', buffer: Buffer.from('x') }]); await d.locator('.attach .bad').waitFor(); await d.locator('.bar .dark').click(); await d.getByText('יש קובץ שלא צורף').waitFor(); await d.getByLabel('הסרת a.exe').click(); await d.getByText('סרטון Loom').click(); await d.getByLabel('קישור לסרטון ב־Loom').fill('https://www.loom.com/share/0123456789abcdef0123456789abcdef')
  await d.locator('.bar .dark').click(); await p.locator('.toast', { hasText: 'לא נשלח מייל' }).waitFor(); ok(await d.locator('.ours').count() === 1 && await d.locator('.ours .ticketFiles li').count() === 1 && await d.locator('.ours a', { hasText: 'צפייה ב־Loom' }).count() === 1 && !(await d.locator('.attach li').count()) && await item.locator('.waits').textContent() === '1', 'answered'); await p.locator('.rowMain').first().click(); await d.getByLabel('סגירת הפנייה').click(); await p.getByText('אין פניות שממתינות').waitFor(); await p.locator('.toast button').click(); await p.locator('.rowMain', { hasText: 'חיבור דומיין' }).waitFor()
})
test('businesses: a stopped one goes on, one is stopped with a question, sign-up asks before it opens', { ...DESK, hash: 'home' }, async (p) => {
  await p.locator('.places button', { hasText: 'עסקים' }).click(); await p.locator('.rowMain', { hasText: 'חוגי דינה' }).click(); const d = p.locator('.detail'); await d.getByText('הרבה כתובות ברשימה לא קיימות').waitFor(); await d.locator('.bar .dark').click(); await d.getByRole('button', { name: 'עצירת השליחה' }).click(); await p.locator('dialog .red').click(); await d.getByText('נעצרה לבדיקה').waitFor()
  const s = p.getByRole('switch', { name: 'הרשמה פתוחה לכולם' }); ok(!(await s.isChecked()), 'closed at first'); await s.click(); await p.locator('dialog .dark').click(); await p.locator('.toast', { hasText: 'ההרשמה פתוחה' }).waitFor(); ok(await s.isChecked(), 'open')
})
/* People and permissions */
const openMe = async (p, item) => { await p.locator('.desk .meButton').click(); await p.getByRole('menuitem', { name: item }).click() }
test('team: the person menu opens it; a role and one ability are changed; undo', { ...DESK, hash: 'home' }, async (p) => {
  await openMe(p, 'צוות והרשאות'); await p.locator('.crew .tr', { hasText: 'moshe@example.com' }).click(); const d = p.locator('.detail'), save = d.getByRole('button', { name: 'שמירת ההרשאות' }); ok(!(await save.count()) || await save.isDisabled(), 'nothing to save yet')
  await d.getByRole('radio', { name: /^צוות/ }).check(); await save.click(); await p.locator('.toast', { hasText: 'ההרשאות עודכנו' }).waitFor(); ok(await p.locator('.crew .tr', { hasText: 'moshe@example.com' }).getByText('צוות').isVisible(), 'the row changed')
  await p.locator('.toast button', { hasText: 'ביטול' }).last().click(); await soon(async () => await p.locator('.crew .tr', { hasText: 'moshe@example.com' }).getByText('צפייה').isVisible(), 'undone')
})
test('team: several addresses are invited at once, a bad one is named', { ...DESK, hash: 'team' }, async (p) => {
  await p.getByRole('button', { name: 'הזמנה', exact: true }).click(); const d = p.locator('dialog'), box = d.getByLabel('כתובות מייל'); await box.fill('chana@example.org, not-an-address'); await d.getByRole('button', { name: /^שליחת/ }).click(); ok(await d.getByText('not-an-address').count() > 0 && await d.isVisible(), 'stays open and says which')
  await box.fill('chana@example.org dov@example.org'); await d.getByRole('button', { name: /^שליחת/ }).click(); await p.locator('.setList', { hasText: 'dov@example.org' }).waitFor(); ok(await p.locator('.setList', { hasText: 'chana@example.org' }).count() === 1, 'both wait')
})
test('team: the only full manager cannot be lowered', { ...DESK, hash: 'team/u1' }, async (p) => { const r = p.locator('.detail').getByRole('radio', { name: /^צפייה/ }); ok(!(await r.count()) || await r.isDisabled(), 'closed') })
test('account: second step, sessions', { ...DESK, hash: 'account' }, async (p) => { ok(await p.getByText('כאן ועכשיו').isVisible() && await p.getByText('Chrome · Windows').first().isVisible(), 'shown') })
test('viewer: everything is readable, and nothing offers a change', { ...DESK, hash: 'subscribers?as=viewer' }, async (p) => {
  const closed = async (w) => ok(!(await p.locator('.page .inline:not(.fixed), .page .head1 .dark, .art .inline:not(.fixed), .art .bar .dark, [aria-label^="הסרה"], [aria-label^="מחיקת"], textarea.replyText').filter({ visible: true }).count()), w + ' offers a change')
  await p.locator('.rowMain').first().click(); await p.locator('.detail').waitFor(); await closed('person'); ok(!(await p.getByRole('checkbox').count()), 'no boxes'); ok(!(await p.locator('.places button', { hasText: 'ייבוא' }).count()), 'no import')
  await p.locator('.places button', { hasText: 'קבוצות' }).click(); await p.locator('.rowMain').nth(1).click(); await p.locator('.detail').waitFor(); await closed('group')
  await p.locator('.places button', { hasText: 'קבצים' }).click(); await closed('files'); await p.locator('.places button', { hasText: 'דיוורים' }).click(); await p.locator('.rowMain').first().click(); await closed('campaign')
})
test('staff: may write, may not send', { ...DESK, hash: 'campaigns?as=staff' }, async (p) => { await p.locator('.rowMain', { hasText: 'ברוכים הבאים' }).click(); await p.locator('.detail, .art').first().waitFor(); ok(!(await p.getByRole('button', { name: 'תזמון', exact: true }).count()), 'no plan'); ok(await p.locator('.page header .dark').isVisible(), 'may start a mail') })
test('a mail made by hand: template, words, undo, reload, plan', { ...DESK, hash: 'templates' }, async (p) => {
  await p.locator('.choice:has(b:text-is("הזמנה"))').click(); await p.locator('.art .u-text .rich').first().click(); await p.keyboard.type('בשעה טובה '); await p.locator('.un').click(); await p.locator('.re').click(); await p.locator('.docName').click(); await p.locator('dialog input').fill('ערב עיון'); await p.keyboard.press('Enter')
  ok((await p.locator('.docName').textContent()) === 'ערב עיון', 'named'); await p.waitForTimeout(300); await p.reload(); await p.locator('.writing .mail').waitFor(); ok((await p.locator('.writing .mail').textContent()).includes('בשעה טובה'), 'kept')
  await p.locator('.goes').getByText('תזמון').click(); await p.locator('.planEnd .dark').click(); await p.locator('.detail').waitFor(); const c = (await DB(p)).campaigns.find((x) => x.title === 'ערב עיון'); ok(c.status === 'scheduled' && JSON.stringify(c.content).includes('בשעה טובה'), 'planned with the words')
})
test('the blank page explains what is missing before it can go out', { ...DESK, hash: 'templates' }, async (p) => { await p.locator('.choice').first().click(); await p.locator('.goes .dark').click(); ok(await p.getByText('חסרה שורת נושא').first().isVisible(), 'explained'); ok(!(await DB(p)).campaigns.some((c) => c.title === 'דיוור חדש' && c.status !== 'draft'), 'not sent') })
test('bubble: Laiby changes the open mail, and the words really change', { ...DESK, hash: 'templates' }, async (p) => {
  await p.locator('.choice', { hasText: 'ניוזלטר' }).click(); await p.locator('.art .u-text .rich').first().click(); await p.keyboard.type('פתיחה. '); const was = await p.locator('.writing .mail').textContent()
  await p.locator('.laibyKnob').click(); await p.locator('.laibyPanel').getByText('קצרי את המייל').click(); await p.waitForTimeout(300); ok((await p.locator('.writing .mail').textContent()).length < was.length, 'shorter'); await p.locator('.laibyPanel').getByText('שני נושא').click(); ok((await p.locator('.writing .mail').textContent()).includes('סטודיו אגוז |'), 'subject')
  await p.locator('.laibyPanel textarea').focus(); await p.keyboard.press('Escape'); ok(!(await p.locator('.laibyPanel').count()) && await p.evaluate(() => document.activeElement.className === 'laibyKnob'), 'Escape closes, focus returns')
})
test('bubble: answers from the data, writes a mail, and can be stopped', { ...DESK, hash: 'campaigns' }, async (p) => {
  await p.locator('.laibyKnob').click(); await p.locator('.asks button').first().click(); ok((await p.locator('.hers').textContent()).includes('תזכורת לנרשמים'), 'the next mail'); await p.locator('.hers .link').click(); await p.locator('.detail').waitFor()
  await p.locator('.laibyPanel textarea').fill('מה מזג האוויר'); await p.keyboard.press('Enter'); ok((await p.locator('.hers').last().textContent()).includes('עוד אין לי תשובה'), 'honest')
  await p.locator('.laibyPanel textarea').fill('כתבי הזמנה לסדנה'); await p.keyboard.press('Enter'); await p.waitForURL(/write\/\d+/, { timeout: 5000 }); await p.locator('.writing .mail').waitFor(); ok(await p.locator('.laibyPanel .messages').isVisible(), 'the conversation stays beside it')
  await p.goto(base + '/#/campaigns'); await p.locator('.laibyPanel textarea').fill('כתבי ניוזלטר'); await p.keyboard.press('Enter'); await p.waitForTimeout(500); if (await p.locator('.stopline button').count()) { await p.locator('.stopline button').click(); await p.locator('.resumeBox button').first().click(); await p.locator('.choices').waitFor() }
})
test('the bubble never covers an action', { ...DESK, hash: 'campaigns' }, async (p) => {
  const clear = () => p.evaluate(() => { const k = document.querySelector('.laibyKnob').getBoundingClientRect(); return [...document.querySelectorAll('.art .bar button, header button')].filter((e) => { const r = e.getBoundingClientRect(); return r.width && r.left < k.right && r.right > k.left && r.top < k.bottom && r.bottom > k.top }).map((e) => e.textContent) })
  await p.locator('.rowMain', { hasText: 'השקת סדנת' }).click(); let l = await clear(); ok(!l.length, 'detail ' + l); await p.locator('.detail').getByLabel('עריכה', { exact: true }).click(); await p.locator('.editorFoot').waitFor(); l = await clear(); ok(!l.length, 'editor ' + l)
})

/* Files by mail, and the studio's own domain */
test('files: upload, rename, a mail with its button, refused types', { ...DESK, hash: 'files' }, async (p) => {
  const put = (name, body) => p.locator('dialog input[type=file]').setInputFiles({ name, mimeType: 'application/octet-stream', buffer: Buffer.from(body) })
  await p.locator('header .dark').click(); await put('virus.exe', 'x'); ok(await p.locator('dialog .dropError').isVisible(), 'type'); await put('big.pdf', Buffer.alloc(4_000_001)); ok((await p.locator('dialog .dropError').textContent()).includes('4MB'), 'size')
  await put('מחירון_חורף.pdf', 'x'); await p.locator('.detail').getByText('מחירון חורף').first().waitFor(); await p.locator('.detail .bar .dark').click(); await p.waitForURL(/write/)
  ok((await p.locator('.art .u-file .attached').textContent()).includes('הקובץ ״מחירון חורף״ מצורף'), 'attached'); await p.locator('.art .u-file').click(); await p.locator('.localTools').getByLabel('עריכה', { exact: true }).click(); await p.locator('dialog').getByRole('radio').nth(1).check(); await p.locator('.sEnd .dark').click(); ok((await p.locator('.art .u-file .actionFace').textContent()) === 'שלחו לי את ״מחירון חורף״', 'button'); await p.locator('.art .bar .dark, .editBar .dark').last().click(); await p.locator('.art .u-file .actionFace').click(); ok((await p.locator('dialog').textContent()).includes('שלחו לי את ״מחירון חורף״'), 'what it opens')
})
test('files: the button can be added in the editor', { ...DESK, hash: 'write/0' }, async (p) => {
  if (!(await p.locator('.localTools').count())) { await p.getByLabel('עריכת תוכן').click(); await p.locator('.art .u-text').first().click() }
  await p.locator('.localTools').getByLabel('הוספת בלוק').click(); await p.locator('#blockShelf').getByText('קובץ מצורף').click(); await p.locator('.filePick button').first().click(); ok(await p.locator('.art .u-file').count() === 1, 'added')
  await p.locator('.localTools').getByLabel('עריכה', { exact: true }).click(); await p.locator('dialog .select, .art .select').first().click(); await p.getByRole('option', { name: 'רשימת ציוד לסדנה' }).click(); await p.locator('.sEnd .dark').click(); await soon(async () => (await p.locator('.art .u-file .attached').textContent()).includes('רשימת ציוד לסדנה'), 'the other file')
})
test('domain: connect, records, disconnect', { ...DESK, hash: 'domain' }, async (p) => {
  const input = p.locator('.domainPage input'); await input.fill('gmail.com'); await p.keyboard.press('Enter'); ok(await p.locator('.domainPage .error').isVisible(), 'refused'); await input.fill('https://egoz.co.il/x'); await p.keyboard.press('Enter')
  await p.getByText('ממתין לרשומות').waitFor(); const [d] = await Promise.all([p.waitForEvent('download'), p.getByRole('button', { name: 'הורדת קובץ הרשומות' }).click()]); ok(d.suggestedFilename() === 'laiby-egoz.co.il.txt', d.suggestedFilename())
  await p.getByRole('button', { name: 'בדיקת הרשומות' }).click(); await p.locator('.joinHero').getByText('egoz@egoz.co.il').waitFor(); await p.getByRole('button', { name: 'ניתוק הדומיין' }).click(); await p.locator('dialog .red').click(); await p.locator('.joinHero').getByText('egoz@laiby.example').waitFor()
})
test('laiby: tells the DNS records of a domain', { ...DESK, hash: 'home' }, async (p) => {
  await p.locator('.laibyKnob').click(); await p.locator('.laibyPanel textarea').fill('חברי את egoz.co.il'); await p.keyboard.press('Enter'); await p.locator('.hers .record').first().waitFor(); ok(await p.locator('.hers .record').count() === 6, 'records'); ok((await p.locator('.hers .record').nth(1).textContent()).includes('inbound-smtp.eu-north-1.amazonaws.com'), 'value')
})
test('laiby: where to buy a domain, in both places', { ...DESK, hash: '' }, async (p) => {
  await p.locator('.composer textarea').fill('איפה קונים דומיין?'); await p.keyboard.press('Enter'); await p.locator('.message.assistant').getByText('Cloudflare').first().waitFor()
  await p.goto(base + '/#/campaigns'); await p.locator('.laibyKnob').click(); await p.locator('.laibyPanel textarea').fill('איך מחברים דומיין?'); await p.keyboard.press('Enter'); await p.locator('.hers .link').last().click(); await p.locator('.domainPage').waitFor()
})

/* What is kept: the log, the trash, the export and the corrections */
const menuTo = async (p, name) => { await p.locator('.meButton').click(); await p.getByRole('menuitem', { name, exact: true }).click() }
test('activity: what I just did is on top, by tab, by person, and opens', { ...DESK, hash: 'groups/g2' }, async (p) => {
  await p.locator('.who .inline').click(); await p.locator('.who input:not([type=file])').fill('קורסים'); await p.keyboard.press('Enter'); ok(await p.locator('.madeBy').textContent().then((t) => t.includes('עדכון אחרון: היום')), 'marked'); await menuTo(p, 'יומן פעילות')
  const first = p.locator('.logList li').first(); await first.getByText('סדנת צילום ← קורסים').waitFor(); ok((await first.locator('.logWho').textContent()) === 'תמר אביטן', 'who')
  await p.getByRole('button', { name: 'צוות וכניסות' }).click(); await p.locator('.logList').getByText('הזמנה לצוות').waitFor(); ok(!(await p.locator('.logList').getByText('קורסים').count()), 'only the team'); await p.getByRole('button', { name: 'הכול', exact: true }).click()
  await p.getByLabel('סינון לפי אדם').click(); await p.getByRole('menuitem', { name: 'נעמי ברקוביץ' }).click(); await p.locator('.listTools .chip').waitFor(); ok((await p.locator('.logWho').allTextContents()).every((t) => t === 'נעמי ברקוביץ'), 'one person'); await p.getByLabel('ביטול הסינון').click()
  await p.locator('.logList .link', { hasText: 'קורסים' }).first().click(); await p.locator('.detail').waitFor(); ok(p.url().includes('groups/g2'), 'opens')
})
test('activity: a manager sees no sign-ins, others see nothing', { ...DESK, hash: 'activity?as=manager' }, async (p) => {
  await p.locator('.logList').first().waitFor(); ok(!(await p.getByRole('button', { name: 'צוות וכניסות' }).count()) && !(await p.getByText('כניסה', { exact: true }).count()), 'hidden'); await p.goto(base + '/#/activity?as=staff'); await p.reload(); await p.getByText('היומן פתוח למנהלים').waitFor(); await p.locator('.meButton').click(); ok(!(await p.getByRole('menuitem', { name: 'יומן פעילות' }).count()) && !(await p.getByRole('menuitem', { name: 'ייצוא כל הנתונים' }).count()), 'not in the menu')
})
test('trash: a group, a file, people and a draft all come back', { ...DESK, hash: 'groups/g1' }, async (p) => {
  const was = await DB(p).catch(() => null); await p.getByLabel('מחיקת הקבוצה').click(); await p.goto(base + '/#/files/f1'); await p.getByLabel('מחיקת הקובץ').click(); await p.goto(base + '/#/campaigns'); await p.locator('.rowMain', { hasText: 'השקת סדנת' }).click(); await p.getByLabel('מחיקת הטיוטה').click(); await p.goto(base + '/#/trash'); await p.reload()
  for (const t of ['לקוחות הסטודיו', 'מחירון 2027', '2 מנויים שהוסרו', 'השקת סדנת צילום']) { await p.getByLabel('שחזור ' + t).click(); await soon(async () => !(await p.getByLabel('שחזור ' + t).count()), t) }
  const db = await DB(p); ok(db.groups.some((g) => g.id === 'g1') && db.subscribers.filter((s) => s.groups.includes('g1') && s.status === 'active').length >= 518 && db.files.some((f) => f.id === 'f1') && !db.subscribers.some((s) => s.ended?.mine), 'all back'); await p.goto(base + '/#/campaigns'); await p.locator('.rowMain', { hasText: 'השקת סדנת' }).waitFor()
})
test('trash: a draft returns with its own audience', { ...DESK, hash: 'campaigns' }, async (p) => {
  const set = () => p.evaluate(() => { const k = 'laiby.demo.v2', d = JSON.parse(localStorage.getItem(k)); d.campaigns.find((c) => c.docId === 0).audience = 'g3'; localStorage.setItem(k, JSON.stringify(d)) }), who = async () => (await DB(p)).campaigns.filter((c) => c.docId === 0).map((c) => c.audience).join()
  await soon(async () => await p.evaluate(() => !!localStorage.getItem('laiby.demo.v2')), 'saved'); await set(); await p.reload(); await p.locator('.rowMain', { hasText: 'השקת סדנת' }).click(); await p.getByLabel('מחיקת הטיוטה').click(); await p.locator('.toast button').click(); await soon(async () => await who() === 'g3', 'undo ' + await who())
  await p.locator('.rowMain', { hasText: 'השקת סדנת' }).click(); await p.getByLabel('מחיקת הטיוטה').click(); await soon(async () => await who() === '', 'deleted'); await p.goto(base + '/#/trash'); await p.reload(); await p.getByLabel('שחזור השקת סדנת צילום').click(); await soon(async () => await who() === 'g3', 'trash ' + await who())
})
test('corrections: a new note after a reload joins the others', { ...DESK, hash: 'groups' }, async (p) => {
  for (const t of ['ראשון', 'שני']) { await p.reload(); await p.getByLabel('תיקון במסך הזה').click(); await p.getByRole('button', { name: 'כל המסך' }).click(); await p.locator('dialog textarea').fill(t); await p.locator('dialog .dark').click(); await p.locator('.toast', { hasText: 'נשמר' }).waitFor() }
  await p.goto(base + '/#/corrections'); await p.locator('.fixList').waitFor(); ok(await p.locator('.fixList > li').count() === 2, 'both')
})
test('trash: for good asks once, and a viewer cannot restore', { ...DESK, hash: 'trash' }, async (p) => {
  await p.getByLabel('אפשרויות לערב פתיחה').click(); await p.getByRole('menuitem', { name: 'מחיקה לצמיתות' }).click(); await p.locator('dialog .red').click(); await soon(async () => !(await p.getByText('ערב פתיחה').count()), 'gone'); await p.goto(base + '/#/trash?as=viewer'); await p.reload(); await p.locator('.bin .tr').nth(1).waitFor(); ok(!(await p.getByRole('button', { name: /שחזור/ }).count()), 'no restore')
})
test('subscribers: one the studio removed returns from the panel', { ...DESK, hash: 'subscribers/s1' }, async (p) => { await p.locator('.detail').getByLabel('הסרה מהרשימה').click(); await p.getByRole('button', { name: 'החזרה לרשימה' }).click(); await p.locator('.who .is-live').waitFor() })
test('corrections: point, write, copy for Claude, done', { ...DESK, hash: 'groups/g2' }, async (p) => {
  await p.context().grantPermissions(['clipboard-read', 'clipboard-write']); await p.getByLabel('תיקון במסך הזה').click(); await p.getByLabel('מחיקת הקבוצה').click(); ok(await p.locator('dialog').getByText('מחיקת הקבוצה').isVisible(), 'the button, not its icon'); ok((await DB(p).catch(() => null))?.groups?.length !== 3, 'nothing was deleted')
  await p.locator('dialog .dark').click(); ok(await p.locator('dialog .error').isVisible(), 'empty'); await p.locator('dialog textarea').fill('הסמל קטן מדי'); await p.locator('dialog .dark').click(); await p.locator('.toast button').click(); await p.locator('.fixList').getByText('הסמל קטן מדי').waitFor()
  await p.getByRole('button', { name: 'העתקה ל־Claude' }).click(); const t = await p.evaluate(() => navigator.clipboard.readText()); ok(t.includes('> הסמל קטן מדי') && t.includes('#/groups/g2') && t.includes('Selector'), t); await p.locator('.fixList input').click(); await p.getByText('אין תיקונים פתוחים').waitFor()
})
test('corrections: words of people are not copied, Escape leaves, nothing happens below', { ...DESK, hash: 'subscribers' }, async (p) => {
  await p.getByLabel('תיקון במסך הזה').click(); await p.keyboard.press('Escape'); ok(!(await p.locator('.pickBar').count()), 'left'); await p.getByLabel('תיקון במסך הזה').click(); await p.locator('.rowMain').first().click(); await p.locator('dialog').getByText('בלי התוכן שכתוב בו').waitFor(); ok(!p.url().includes('subscribers/'), 'no navigation')
})
test('export: the demo says there is nothing to download', { ...DESK, hash: 'home' }, async (p) => { await menuTo(p, 'ייצוא כל הנתונים'); await p.locator('dialog').getByText('זו הדגמה').waitFor(); ok(await p.locator('dialog .dark').isDisabled(), 'off') })

/* Hebrew dates and the bell */
test('dates: both calendars, one of them by choice, and the name of a festival', { ...DESK, hash: 'account', time: '2026-12-29T10:00:00' }, async (p) => {
  await p.getByRole('button', { name: 'עברי בלבד' }).click(); await p.evaluate(() => { location.hash = '#/subscribers' }); await p.clock.runFor(900); ok((await p.locator('.cDate .when').allTextContents()).every((t) => /^(היום|אתמול),|׳|״/.test(t)) && !(await p.locator('.cDate .when small').count()), 'hebrew only'); ok((await p.locator('.foldHead').first().textContent()).includes('כסלו–טבת'), 'month')
  await p.evaluate(() => { location.hash = '#/campaigns' }); await p.clock.runFor(500); await p.locator('.rowMain', { hasText: 'השקת סדנת' }).click(); await p.clock.runFor(300); await p.locator('.detail').getByRole('button', { name: 'תזמון' }).first().click(); await p.clock.runFor(300)
  for (let i = 0; i < 3; i++) { await p.getByLabel('החודש הבא').click(); await p.clock.runFor(100) } ok(await p.getByRole('button', { name: /23 במרץ, י״ד, פורים/ }).isVisible(), 'purim'); await p.getByLabel('החודש הבא').click(); ok(await p.getByRole('button', { name: /22 באפריל, ט״ו, פסח, אין שליחה בפסח/ }).isDisabled(), 'closed by name')
})
test('bell: unread, opened, chosen, and gone after a reload', { ...DESK, hash: 'home' }, async (p) => {
  const bell = p.locator('.bell'); ok(/חדש/.test(await bell.getAttribute('aria-label')), 'unread'); await bell.focus(); await p.keyboard.press('Enter'); await p.locator('.bellPop .fresh').first().waitFor(); await p.getByLabel('על מה להודיע לי').click(); await p.locator('.bellPop').getByRole('checkbox', { name: 'פניות שמחכות לאישור' }).click(); await p.getByLabel('חזרה להתראות').click(); await soon(async () => !(await p.locator('.bellPop').getByText('פנייה שממתינה לאישור').count()), 'off')
  await p.keyboard.press('Escape'); ok(!(await p.locator('.bellPop').count()), 'closed'); await p.reload(); await soon(async () => (await bell.getAttribute('aria-label')) === 'התראות', 'read'); await bell.click(); await p.locator('.bellPop li button', { hasText: 'דיוור מתוזמן יצא' }).click(); ok(p.url().includes('campaigns/'), 'opens')
})
test('bell: a viewer hears nothing about the team', { ...DESK, hash: 'home?as=viewer' }, async (p) => { await p.locator('.bell').click(); await p.locator('.bellPop li').first().waitFor(); ok(!(await p.locator('.bellPop').getByText(/מחיקת קבוצה|ייבוא/).count()) && !(await p.locator('.bellPop footer').count()), 'only its own') })

/* Fields, conditions, views */
test('table: a condition, a saved view, a change to it, and undo of its deletion', { ...DESK, hash: 'subscribers' }, async (p) => {
  await p.locator('.filter').click(); await p.getByRole('button', { name: 'לפי כל עמודה' }).click(); await p.getByLabel('תנאי 1: ערך').click(); await p.getByRole('option', { name: 'אלעד' }).click(); const n = parseInt((await p.locator('.listTools .count').textContent()).replace(',', '')); ok(n > 50 && n < 400, 'filtered ' + n)
  await p.getByRole('button', { name: 'תנאי', exact: true }).click(); await p.getByLabel('תנאי 2: עמודה').click(); await p.getByRole('option', { name: 'שם' }).click(); await p.getByLabel('תנאי 2: ערך').fill('לאה'); await soon(async () => parseInt(await p.locator('.listTools .count').textContent()) < n, 'both'); await p.getByLabel('איך התנאים פועלים יחד').click(); await p.getByRole('option', { name: 'אחד התנאים' }).click(); await soon(async () => parseInt((await p.locator('.listTools .count').textContent()).replace(',', '')) > n, 'any')
  await p.getByLabel('סגירת התנאים').click(); await p.getByLabel('תצוגות והורדה').click(); await p.getByRole('menuitem', { name: 'שמירה כתצוגה חדשה' }).click(); await p.keyboard.type('מועדון'); await p.keyboard.press('Enter'); const tab = p.locator('.views button', { hasText: 'מועדון' }); await tab.waitFor(); ok(await tab.getAttribute('aria-pressed') === 'true' || await tab.getAttribute('aria-selected') === 'true' || await tab.getAttribute('aria-current') === 'true', 'chosen')
  await p.getByLabel('ביטול התנאים').click(); await p.locator('.toViews').click(); await p.getByRole('menuitem', { name: /שמירת השינויים/ }).click(); ok((await DB(p)).views.find((v) => v.name === 'מועדון').spec.rules.length === 0, 'updated')
  await p.locator('.toViews').click(); await p.getByRole('menuitem', { name: 'מחיקת התצוגה' }).click(); await soon(async () => !(await tab.count()), 'deleted'); await p.locator('.toast button').click(); await tab.waitFor()
})
test('table: columns, a new field, and its value in the panel', { ...DESK, hash: 'subscribers' }, async (p) => {
  await p.getByLabel('עמודות', { exact: true }).click(); await p.locator('.picker').getByRole('checkbox', { name: 'עיר' }).click(); await p.locator('.picker').getByRole('checkbox', { name: 'קבוצות' }).click(); await p.getByRole('button', { name: 'שדות של העסק' }).click(); await p.getByRole('button', { name: 'שדה חדש' }).click(); await p.keyboard.type('עיר'); await p.keyboard.press('Enter'); ok(await p.locator('dialog .error').isVisible(), 'taken'); await p.locator('dialog input').fill('חידוש'); await p.locator('dialog .select').click(); await p.getByRole('option', { name: 'תאריך' }).click(); await p.locator('dialog .dark').click(); await p.getByRole('button', { name: 'סגירה', exact: true }).last().click()
  ok(await p.locator('.head .cOwn', { hasText: 'עיר' }).first().isVisible() && !(await p.locator('.head .cGroups').first().isVisible()), 'shown and hidden'); await p.reload(); await p.locator('.head .cOwn').first().waitFor()
  await p.locator('.rowMain').first().click(); await p.getByRole('button', { name: /עריכת חידוש/ }).click(); await p.keyboard.type('31.2.2027'); await p.keyboard.press('Enter'); ok(await p.locator('.ownFields .error').isVisible(), 'no such day'); await p.locator('.ownFields input').fill('5.3.2027'); await p.keyboard.press('Enter'); await p.locator('.toast').waitFor(); ok(JSON.stringify(await DB(p)).includes('2027-03-05'), 'stored')
})
test('table: the file holds what is on the screen', { ...DESK, hash: 'subscribers' }, async (p) => {
  await p.locator('.views button', { hasText: 'לקוחות בירושלים' }).click(); await p.locator('.toViews').click(); const [d] = await Promise.all([p.waitForEvent('download'), p.getByRole('menuitem', { name: 'הורדה לאקסל' }).click()]), text = require('fs').readFileSync(await d.path(), 'utf8'), rows = text.trim().split('\r\n'); ok(rows[0].includes('"עיר"') && rows.slice(1).every((r) => r.includes('ירושלים')), 'rows'); ok(rows.length - 1 === parseInt((await p.locator('.listTools .count').textContent()).replace(',', '')), 'count')
})
test('table: a viewer uses views and changes nothing', { ...DESK, hash: 'subscribers?as=viewer' }, async (p) => { await p.locator('.views button', { hasText: 'לקוחות בירושלים' }).click(); await p.locator('.toViews').click(); ok(!(await p.locator('.context').count()), 'nothing to do'); await p.locator('.rowMain').first().click(); await p.locator('.ownFields').waitFor(); ok(!(await p.locator('.ownFields :is(button,input)').count()), 'read only') })
test('erase: one question, everything goes, and the address does not return', { ...DESK, hash: 'subscribers/s2' }, async (p) => {
  const mail = await p.locator('.who .inline').nth(1).textContent(); await p.getByRole('button', { name: 'מחיקת כל הפרטים, לבקשת הנמען' }).click(); await p.getByRole('button', { name: 'מחיקה לצמיתות' }).click(); await soon(async () => !(await p.locator('.detail').count()), 'closed'); ok(!JSON.stringify(await DB(p)).includes(mail), 'nothing left')
  await p.getByRole('button', { name: 'הוספה', exact: true }).click(); await p.getByRole('menuitem', { name: 'כתובת אחת' }).click(); await p.locator('dialog input').first().fill(mail); await p.keyboard.press('Enter'); ok((await p.locator('dialog .error').textContent()).includes('נמחקו לבקשת'), 'refused')
})
test('erase: only a full manager is offered it', { ...DESK, hash: 'subscribers/s2?as=manager' }, async (p) => { await p.locator('.who').waitFor(); ok(!(await p.getByText('מחיקת כל הפרטים').count()), 'hidden') })

/* Accessibility, by axe: WCAG 2.1 A and AA */
const axe = require('axe-core').source
for (const w of [1440, 390]) for (const s of [...STATES.filter((x) => !x.includes('?') && x !== 'showcase'), 'home?as=viewer', 'subscribers?state=empty']) test(`axe ${w} /${s}`, { w, h: 900, touch: w < 900, hash: s }, async (p) => {
  await p.emulateMedia({ reducedMotion: 'reduce' }); await p.evaluate(axe); const run = p.evaluate(() => window.axe.run(document, { runOnly: ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa'] }).then((r) => r.violations.flatMap((v) => v.nodes.map((n) => v.id + ' ' + n.target.join(' '))))), bad = await run; ok(!bad.length, bad.slice(0, 5).join(' | '))
})

/* Phone, by touch */
test('phone: panel opens over the list, back returns', { ...PHONE, hash: 'subscribers' }, async (p) => { await p.locator('.rowMain').nth(1).tap(); await soon(async () => await p.locator('.detail').isVisible() && !(await p.locator('.page').isVisible()), 'panel'); await p.goBack(); await soon(() => p.locator('.page').isVisible(), 'browser back'); await p.getByLabel('תפריט').tap(); await p.locator('.overlay button', { hasText: 'דיוורים' }).tap(); await soon(async () => await p.locator('.mails').isVisible() && !(await p.locator('.overlay').count()), 'menu') })
test('phone: touch targets', { ...PHONE, hash: 'subscribers' }, async (p) => { const small = await p.evaluate(() => [...document.querySelectorAll('.page button')].filter((e) => { const r = e.getBoundingClientRect(); return r.width && (r.height < 30 || r.width < 28) && !e.matches('.rowMain,.sort') }).map((e) => e.outerHTML.slice(0, 80) + e.offsetHeight)); ok(!small.length, small.slice(0, 3).join('\n')) })

/* Workspace with real motion */
test('workspace: write, pause, refine, resume, undo', { ...DESK, hash: '' }, async (p) => {
  await p.locator('.composer textarea').fill('כתבי הזמנה לסדנת צילום'); await p.keyboard.press('Enter'); await p.locator('.stopline button').click(); await p.locator('.resumeBox textarea').fill('קצרי את המייל'); await p.getByText('המשך יצירה').click(); await p.locator('.art .mail').waitFor({ timeout: 9000 }); await p.waitForTimeout(3500)
  const text = () => p.locator('.art .u-text').textContent(), a = await text(); await p.getByLabel('עריכת תוכן').click(); await p.locator('.art .u-text .rich').click(); await p.keyboard.press('End'); await p.keyboard.type(' תוספת'); ok((await text()).includes('תוספת'), 'typed'); await p.getByLabel('ביטול עריכה').click(); ok((await text()) === a, 'undo'); await p.getByLabel('ביצוע חוזר').click(); ok((await text()).includes('תוספת'), 'redo')
  await p.locator('.art .u-cover').click(); const before = await p.locator('.art .unit').count(); await p.locator('.localTools').getByLabel('שכפול').click(); ok(await p.locator('.art .unit').count() === before + 1, 'duplicate'); await p.keyboard.press('Control+z')
})
test('workspace: every icon button has a tooltip', { ...DESK, hash: '' }, async (p) => { await p.locator('.hist button').first().click(); await p.getByLabel('שליחת טסט').hover(); await p.waitForTimeout(700); ok(await p.locator('#laibyHint').isVisible(), 'tooltip'); ok(!(await p.locator('button svg').evaluateAll((l) => l.map((e) => e.closest('button')).filter((b) => !b.textContent.trim() && !b.dataset.tip && !b.matches('.send')).length)), 'without tip') })
test('search dialog by keyboard', { ...DESK, hash: 'subscribers' }, async (p) => { await p.keyboard.press('Control+k'); await p.keyboard.type('ניוזלטר'); await p.keyboard.press('Enter'); await p.waitForTimeout(300); ok(await p.locator('.art .mail').isVisible(), 'opened from another screen') })

/* A picture of a person */
const PIC = async (p, w = 900, h = 1400, colour = '#7fae98') => Buffer.from((await p.evaluate(([w, h, colour]) => { const c = document.createElement('canvas'); c.width = w; c.height = h; const g = c.getContext('2d'); g.fillStyle = colour; g.fillRect(0, 0, w, h); g.fillStyle = '#003e35'; g.fillRect(w / 3, h / 3, w / 3, w / 3); return c.toDataURL('image/png') }, [w, h, colour])).split(',')[1], 'base64')
test('picture: add, replace, take off, and undo each', { ...DESK, hash: 'subscribers' }, async (p) => {
  await p.locator('.people .rowMain').first().click(); const id = p.url().split('/').pop(), face = async () => (await DB(p))?.subscribers.find((s) => s.id === id).face, put = async (c) => p.locator('.faceEdit input').setInputFiles({ name: 'a.png', mimeType: 'image/png', buffer: await PIC(p, 900, 1400, c) })
  const choose = p.waitForEvent('filechooser'); await p.getByRole('button', { name: 'הוספת תמונה' }).click(); await choose
  await put('#7fae98'); await p.locator('.who .avatar img').waitFor(); const one = await face(); ok(one.startsWith('data:image/jpeg') && one.length < 60000, 'small: ' + one.length); await p.locator('.people .tr.selected .avatar img').waitFor()
  ok(await p.locator('.who .avatar img').evaluate((i) => i.naturalWidth === 256 && i.naturalHeight === 256), 'square')
  await p.getByRole('button', { name: 'עריכת התמונה' }).click(); const again = p.waitForEvent('filechooser'); await p.getByRole('menuitem', { name: 'החלפת התמונה' }).click(); await again; await put('#d9b48f'); await soon(async () => (await face()) !== one, 'replaced'); await p.locator('.toast button').last().click(); await soon(async () => (await face()) === one, 'the first is back')
  await p.getByRole('button', { name: 'עריכת התמונה' }).click(); await p.getByRole('menuitem', { name: 'הסרת התמונה' }).click(); await p.locator('.who .avatar img').waitFor({ state: 'detached' }); await p.locator('.toast button').last().click(); await p.locator('.who .avatar img').waitFor(); await p.reload(); await p.locator('.who .avatar img').waitFor()
})
test('picture: a file that is not one is explained', { ...DESK, hash: 'subscribers/s1' }, async (p) => { await p.locator('.faceEdit input').setInputFiles({ name: 'a.png', mimeType: 'image/png', buffer: Buffer.from('not a picture') }); await p.locator('.toast', { hasText: 'התמונה לא נקראת' }).waitFor(); ok(await p.getByRole('button', { name: 'הוספת תמונה' }).isEnabled(), 'can try again') })
test('picture: whoever only looks cannot change it', { ...DESK, hash: 'subscribers/s1?as=viewer' }, async (p) => { await p.locator('.who .avatar').waitFor(); ok(!(await p.locator('.faceEdit').count()), 'no button') })

;(async () => {
  const only = process.argv[3], list = tests.filter((t) => !only || t.name.includes(only)), b = await chromium.launch(), bad = []
  const work = async () => { for (let t; (t = list.shift());) {
    const c = await b.newContext({ viewport: { width: t.opt.w, height: t.opt.h }, hasTouch: !!t.opt.touch, locale: 'he-IL', timezoneId: t.opt.zone ?? 'Asia/Jerusalem' }), p = await c.newPage(), errors = []
    p.setDefaultTimeout(4000); p.on('pageerror', (e) => errors.push(e.message)); p.on('console', (m) => m.type() === 'error' && errors.push(m.text()))
    try { if (t.opt.time) await p.clock.install({ time: new Date(t.opt.time + '+02:00') }); await p.goto(base + '/#/' + (t.opt.hash ?? '')); if (t.opt.time) await p.clock.runFor(900); else await p.waitForTimeout(600); await t.f(p); if (errors.length) throw new Error('console: ' + errors[0]) }
    catch (e) { bad.push(t.name); console.log('FAIL', t.name, '\n    ', e.message.split('\n').slice(0, 4).join(' ').slice(0, 420)) }
    await c.close()
  } }
  const total = list.length; await Promise.all(Array.from({ length: 5 }, work)); await b.close()
  console.log(`${total - bad.length} of ${total} passed`); process.exit(bad.length ? 1 : 0)
})()
