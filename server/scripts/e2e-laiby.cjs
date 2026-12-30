/* Laiby writes and changes a mail, in a real browser. With LIVE=1 the real model answers, which costs about ten cents.
   Run from server/ after building the app:  node scripts/e2e-laiby.cjs [folder for screenshots] */
const { chromium } = require('playwright'), assert = require('node:assert/strict'), path = require('node:path'), PORT = 5619
;(async () => {
  const out = process.argv[2], live = !!process.env.LIVE, { setup, signedIn } = await import('../test/kit.ts'), { serve } = await import('../src/http.ts'), { call } = await import('../src/writer.ts')
  const k = await setup(), url = 'http://localhost:' + PORT, spent = { input: 10, cached: 0, output: 10, ms: 1 }; let usd = 0
  const block = (from, type, text) => ({ from, type, text }), fake = async (_k, _m, a) => {
    await new Promise((r) => setTimeout(r, a.request.includes('לאט') ? 4000 : 500))
    const raw = /מזג/.test(a.request) ? { reply: 'אפשר להיעזר בי בכתיבה ובעריכה של דיוורים.', mail: null }
      : !a.mail.length ? { reply: 'הכנתי הזמנה לסדנה.', mail: { title: 'סדנת צילום', subject: 'סדנת צילום בטלפון', blocks: [block(null, 'cover', 'לצלם את המוצרים'), block(null, 'text', 'יום שני, 20:00, ירמיהו 12.\n\n180 ש״ח למשתתפת.'), block(null, 'cta', 'להרשמה, השיבו עם השם.')] } }
      : { reply: 'עדכנתי.', mail: { title: 'סדנת צילום', subject: a.mail[0].text, blocks: [block(1, 'cover', null), block(2, 'text', a.request.includes('200') ? 'יום שני, 20:00, ירמיהו 12.\n\n200 ש״ח למשתתפת.' : 'קצר.'), block(3, 'cta', null)] } }
    return { raw: JSON.stringify(raw), spent }
  }
  const writer = { key: process.env.OPENAI_API_KEY || 'proxy-injected', daily: 5, model: { name: 'gpt-6.3-astra', effort: 'low' }, call: live ? call : fake }
  const web = serve({ ...k.deps, now: () => new Date() }, { writer, mailgunKey: 'mg', brevoHook: '', publicUrl: url, app: path.resolve(__dirname, '../../app/dist'), carriers: {} })
  await new Promise((ok) => web.server.listen(PORT, 'localhost', ok))
  const b = await chromium.launch(), errors = [], ok = (t) => console.log('ok  ' + t)
  const ctx = await b.newContext({ viewport: { width: 1440, height: 900 }, deviceScaleFactor: out ? 2 : 1, locale: 'he-IL', timezoneId: 'Asia/Jerusalem' }), p = await ctx.newPage(); p.setDefaultTimeout(30000); p.on('pageerror', (e) => errors.push(e.message))
  const [name, value] = (await signedIn(k)).split('='); await ctx.addCookies([{ name, value, url }])
  const shot = async (n) => { if (out) for (const [w, h] of [[1440, 900], [390, 844]]) { await p.setViewportSize({ width: w, height: h }); await p.waitForTimeout(400); await p.screenshot({ path: path.join(out, `ai-${n}-${w}.png`) }) } await p.setViewportSize({ width: 1440, height: 900 }) }
  const say = async (t) => { await p.locator('.composer textarea').fill(t); await p.keyboard.press('Enter') }, body = () => p.locator('.art .mail').innerText()
  try {
    await p.goto(url + '/#/'); await p.getByText('נשארו').waitFor(); assert.equal(await p.getByText('מצב הדגמה').count(), 0); await shot('home'); ok('the workspace is real: no demo mark, and what is left is said')
    await say('הזמנה לסדנת צילום מוצרים בטלפון, יום שני ב20:00 ברחוב ירמיהו 12, 180 ש״ח למשתתפת. הרשמה במייל חוזר'); await p.locator('.message.busy').waitFor(); await p.locator('.art .mail').waitFor(); assert.match(await body(), /180/); assert.match(await body(), /ירמיהו 12/); await shot('new'); ok('a request became a mail')
    await say('המחיר השתנה, 200 ש״ח'); await p.locator('.art.waits').waitFor(); await p.locator('.art:not(.waits) .mail', { hasText: '200' }).waitFor(); assert.ok(!(await body()).includes('180')); ok('a change went into the open mail'); await shot('edit')
    await p.getByLabel('היסטוריית גרסאות').click(); await p.locator('dialog').getByText('עדכון בשיחה').first().waitFor(); await p.keyboard.press('Escape'); ok('and is a version of its own')
    if (!live) { await say('כתבי לאט'); await p.locator('.art.waits').waitFor(); await p.keyboard.press('Control+z'); await p.waitForTimeout(200); assert.ok((await body()).includes('200')); await p.locator('.art:not(.waits)').waitFor(); await p.locator('.art .mail', { hasText: 'קצר.' }).waitFor(); await p.locator('.composer textarea').blur(); await p.keyboard.press('Control+z'); await p.locator('.art .mail', { hasText: '200' }).waitFor(); ok('undo waits for the answer, and then takes it back') }
    await p.reload(); await p.locator('.list button, .hist button').first().click(); await p.locator('.art .mail', { hasText: '200' }).waitFor(); ok('it is still there after a refresh')
    await p.getByRole('button', { name: 'שיחה חדשה' }).first().click(); await say('מה מזג האוויר מחר?'); await p.locator('.message.assistant').waitFor(); assert.equal(await p.locator('.art').count(), 0); await shot('talk'); ok('a question gets words, not a mail')
    if (!live) { await p.getByRole('button', { name: 'שיחה חדשה' }).first().click(); await say('כתבי לאט'); await p.getByLabel('עצירה').click(); await p.waitForTimeout(300); assert.equal(await p.locator('.composer textarea').inputValue(), 'כתבי לאט'); await p.waitForTimeout(4300); assert.equal(await p.locator('.art').count(), 0); ok('a stopped request returns the words, and a late answer changes nothing') }
    usd = Number((await k.db.system((q) => q('select coalesce(sum(usd), 0) as n from writings')))[0].n); assert.deepEqual(errors, []); ok('no errors in the browser' + (live ? `, $${usd.toFixed(3)}` : ''))
  } catch (e) { console.error('FAILED', e); await p.screenshot({ path: path.join(out || '/tmp', 'ai-failed.png') }); process.exitCode = 1 }
  await b.close(); await web.close(); await k.db.close()
})()
