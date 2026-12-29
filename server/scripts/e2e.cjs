/* The whole loop in a real browser: sign in with a mailed code, a signed mail arrives, the person appears live, the owner edits the reply, the next person gets it.
   Run from server/ after building the app:  node scripts/e2e.cjs [folder for screenshots] */
const { chromium } = require('playwright'), { createHmac } = require('node:crypto'), assert = require('node:assert/strict'), path = require('node:path')
;(async () => {
  const out = process.argv[2], { setup, letter, giveApp, DOMAIN } = await import('../test/kit.ts'), { serve } = await import('../src/http.ts'), { flush } = await import('../src/mail.ts')
  let n0 = 0; const k = await setup(), app = await giveApp(k), kick = () => setTimeout(() => flush(k.db, k.provider).catch(console.error), 20)
  const web = serve(k.deps, { mailgunKey: 'mg', brevoHook: '', publicUrl: 'http://localhost', app: path.resolve(__dirname, '../../app/dist'), kick, founder: 'owner@studio.example' })
  await new Promise((ok) => web.server.listen(0, '127.0.0.1', ok))
  const url = `http://127.0.0.1:${web.server.address().port}`, until = async (f, what) => { for (let i = 0; i < 100; i++) { const v = await f(); if (v) return v; await new Promise((r) => setTimeout(r, 50)) } throw new Error('never happened: ' + what) }
  const arrive = async (o, to = 'egoz@' + DOMAIN) => { const t = String(Math.floor(Date.now() / 1000)), r = await fetch(url + '/hooks/mail/mime', { method: 'POST', body: new URLSearchParams({ recipient: to, timestamp: t, token: 'x' + ++n0, signature: createHmac('sha256', 'mg').update(t + 'x' + n0).digest('hex'), 'body-mime': (await letter({ ...o, to })).toString() }) }); return (await r.json()).outcomes[0] }
  const browser = await chromium.launch(), p = await browser.newPage({ viewport: { width: 1440, height: 900 }, deviceScaleFactor: 2, locale: 'he-IL', timezoneId: 'Asia/Jerusalem' }), errors = []
  p.on('pageerror', (e) => errors.push(e.message)); p.on('console', (m) => { if (m.type() === 'error' && !/40[13]/.test(m.text())) errors.push(m.text()) })
  const shot = (n) => out && p.screenshot({ path: path.join(out, n + '.png') }), ok = (t) => console.log('ok  ' + t)
  try {
    await p.goto(url + '/#/groups'); await p.getByLabel('כתובת מייל').fill('owner@studio.example'); await shot('sign-in'); await p.getByRole('button', { name: 'שליחת קוד' }).click()
    const code = /\d{4} \d{4}/.exec((await until(() => k.sent[0], 'login mail')).text)[0]; await p.getByLabel('קוד בן 8 ספרות').fill(code); await p.getByRole('button', { name: 'כניסה' }).click(); await p.getByLabel('קוד בן 6 ספרות').fill(app.code()); await p.getByRole('button', { name: 'אישור' }).click()
    await p.getByRole('heading', { name: 'egoz@' + DOMAIN }).waitFor(); assert.equal(await p.getByText('מצב הדגמה').count(), 0); ok('signed in with a mailed code; no demo badge')
    await p.waitForTimeout(300); assert.equal(await arrive({ name: 'מרים כהן' }), 'joined')
    await p.locator('.recent .arrived', { hasText: 'מרים כהן' }).waitFor(); await p.locator('.turn .run').waitFor({ state: 'attached' }); await p.waitForTimeout(500); await shot('live'); ok('a signed mail arrived and the person appeared without a refresh')
    await p.getByRole('button', { name: 'קבוצה חדשה' }).click(); await p.getByLabel('שם הקבוצה').fill('סדנאות'); await p.getByRole('button', { name: 'יצירת הקבוצה' }).click()
    await p.getByLabel('שורת הנושא').fill('נרשמת לסדנה'); await p.getByLabel('תוכן המייל').fill('שלום {שם},\nשמרנו לך מקום.'); await p.getByRole('heading', { name: 'כתובת ההצטרפות', exact: true }).click(); await p.getByText('מייל ההצטרפות נשמר').waitFor()
    const n = k.sent.length; assert.equal(await arrive({ from: 'sara@post.example', name: 'שרה לוי' }, 'egoz.1@' + DOMAIN), 'joined')
    const m = await until(() => k.sent[n], 'reply'); assert.equal(m.subject, 'נרשמת לסדנה'); assert.match(m.text, /^שלום שרה לוי,\nשמרנו לך מקום\.[\s\S]*להסרה מהרשימה השיבו ״הסרה״$/); assert.equal(m.from.email, 'egoz.1@' + DOMAIN); ok('the group replies from its own address with the edited words and the way out')
    await p.getByRole('button', { name: 'שליחת ניסיון אליי' }).click(); assert.equal((await until(() => k.sent[n + 1], 'test mail')).to, 'owner@studio.example'); ok('the owner gets a test mail')
    assert.equal(await arrive({ from: 'fake@post.example', sign: false }), 'held'); await p.getByRole('button', { name: 'לבדיקה' }).click(); await p.getByRole('button', { name: 'צירוף' }).click(); await p.getByText('אין פניות שמחכות להחלטה').waitFor(); await p.keyboard.press('Escape'); ok('an unverified mail waited for the owner, and one click added it')
    assert.equal(await arrive({ from: 'sara@post.example', text: 'הסרה' }, 'egoz.1@' + DOMAIN), 'removed'); await p.goto(url + '/#/subscribers'); await p.getByRole('button', { name: /הוסרו/ }).click(); await p.locator('.tr', { hasText: 'שרה לוי' }).waitFor(); await shot('subscribers'); ok('one word removed her')
    await p.goto(url + '/#/groups/all'); const draft = p.getByLabel('תוכן המייל'); await draft.fill('באמצע כתיבה'); assert.equal(await arrive({ from: 'dan@post.example', name: 'דן' }), 'joined'); await p.locator('.recent li', { hasText: 'דן' }).waitFor(); assert.equal(await draft.inputValue(), 'באמצע כתיבה'); ok('someone joined while the owner was typing, and no word was lost')
    await p.goto(url + '/#/subscribers'); await p.getByRole('button', { name: /פעילים/ }).click(); await p.locator('.tr', { hasText: 'מרים כהן' }).locator('.rowMain').click(); await p.locator('.detail').getByLabel('הסרה מהרשימה').click(); await p.waitForTimeout(700)
    await p.locator('.toast button', { hasText: 'ביטול' }).click(); await until(async () => (await (await p.request.get(url + '/api/state')).json()).subscribers.find((x) => x.name === 'מרים כהן').status === 'active', 'undo on the server'); ok('undo works after the server refreshed the list')
    const before = k.sent.length; await p.getByLabel('הודעה לתמיכה').click(); await p.getByLabel('מה קרה, או מה חסר?').fill('שאלה על הייבוא'); await p.locator('dialog').getByRole('button', { name: 'שליחה' }).click(); await p.getByText('ההודעה נשלחה לתמיכה').waitFor()
    await p.goto(url + '/#/tickets'); await p.locator('.rowMain', { hasText: 'שאלה על הייבוא' }).click(); await p.locator('.detail').getByText('נכתב במסך מנויים').waitFor(); assert.equal(k.sent.length, before); await p.locator('.detail textarea').fill('בדקנו, זה תוקן'); await p.locator('.detail').getByRole('button', { name: 'שליחת התשובה' }).click()
    const s = await until(() => k.sent[before], 'answer'); assert.equal(s.to, 'owner@studio.example'); assert.equal(s.from.email, 'support@' + DOMAIN); assert.match(s.text, /^בדקנו, זה תוקן/); await p.getByText('אין פניות שממתינות').waitFor(); await shot('tickets'); await p.goto(url + '/#/subscribers'); ok('a message to support waited as a ticket, and the answer left by mail')
    await p.reload(); await p.locator('.tr', { hasText: 'מרים כהן' }).waitFor(); ok('everything is still there after a refresh')
    assert.deepEqual(errors, []); ok('no errors in the browser')
  } catch (e) { console.error('FAILED', e); if (out) await shot('failed'); process.exitCode = 1 }
  await browser.close(); await web.close(); await k.db.close()
})()
