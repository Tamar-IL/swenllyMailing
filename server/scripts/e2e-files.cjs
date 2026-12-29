/* A file asked for by mail, in a real browser against the real server: the owner uploads it, sends a mail with the button, a subscriber asks and gets the file, a stranger answers once first; then the domain screen.
   Run from server/ after building the app:  node scripts/e2e-files.cjs [folder for screenshots] */
const { chromium } = require('playwright'), { createHmac } = require('node:crypto'), assert = require('node:assert/strict'), path = require('node:path')
;(async () => {
  const out = process.argv[2], { setup, letter, resolver, DOMAIN } = await import('../test/kit.ts'), { serve } = await import('../src/http.ts'), { flush } = await import('../src/mail.ts'), { sendSome } = await import('../src/campaigns.ts')
  const now = () => new Date(), k = await setup(), zone = {}, D = 'egoz.example', PDF = Buffer.from('%PDF-1.7 price list')
  const kick = () => setTimeout(async () => { try { await flush(k.db, k.provider); while (await sendSome(k.db, { domain: DOMAIN, base: '' }, k.provider, now) === 'more'); } catch (e) { console.error(e) } }, 20)
  const lines = (ok) => [{ type: 'MX', name: D, value: 'mxa.eu.mailgun.org', priority: 10, ok }, { type: 'TXT', name: D, value: 'v=spf1 include:eu.mailgun.org ~all', ok }], carriers = { open: async () => lines(false), check: async () => ({ ok: true, lines: lines(true) }), route: async () => {} }
  const names = async (n, t) => zone[t + ' ' + n] ?? resolver(n, t)
  const web = serve({ ...k.deps, resolver: names }, { carriers, mailgunKey: 'mg', brevoHook: '', publicUrl: 'http://localhost', app: path.resolve(__dirname, '../../app/dist'), kick })
  await new Promise((ok) => web.server.listen(0, '127.0.0.1', ok))
  const url = `http://127.0.0.1:${web.server.address().port}`, until = async (f, what) => { for (let i = 0; i < 100; i++) { const v = await f(); if (v) return v; await new Promise((r) => setTimeout(r, 50)) } throw new Error('never happened: ' + what) }
  let n = 0; const arrive = async (o, to) => { const t = String(Math.floor(Date.now() / 1000)), r = await fetch(url + '/hooks/mail/mime', { method: 'POST', body: new URLSearchParams({ recipient: to, timestamp: t, token: 'x' + ++n, signature: createHmac('sha256', 'mg').update(t + 'x' + n).digest('hex'), 'body-mime': String(await letter({ to, ...o })) }) }); assert.equal(r.status, 200); return r.text() }
  const b = await chromium.launch(), p = await b.newPage({ viewport: { width: 1440, height: 900 }, deviceScaleFactor: 2, locale: 'he-IL', timezoneId: 'Asia/Jerusalem' }), errors = []; p.setDefaultTimeout(6000)
  p.on('pageerror', (e) => errors.push(e.message)); p.on('console', (m) => { if (m.type() === 'error' && !/401/.test(m.text())) errors.push(m.text()) })
  const shot = (x) => out && p.screenshot({ path: path.join(out, x + '.png') }), ok = (t) => console.log('ok  ' + t)
  try {
    await p.goto(url + '/#/files'); await p.getByLabel('כתובת מייל').fill('owner@studio.example'); await p.getByRole('button', { name: 'שליחת קוד' }).click()
    await p.getByLabel('קוד בן 8 ספרות').fill(/\d{4} \d{4}/.exec((await until(() => k.sent[0], 'code')).text)[0]); await p.getByRole('button', { name: 'כניסה' }).click()
    await arrive({ from: 'miriam@post.example', name: 'מרים כהן' }, 'egoz@' + DOMAIN); await p.getByRole('button', { name: 'קובץ חדש' }).click()
    await p.locator('dialog input[type=file]').setInputFiles({ name: 'מחירון.pdf', mimeType: 'application/pdf', buffer: PDF }); await p.locator('.detail').getByText('עוד לא ביקשו את הקובץ').waitFor(); ok('the owner uploaded a file')
    await p.getByRole('button', { name: 'דיוור עם הקובץ' }).click(); await p.locator('.art .u-subject [contenteditable]').click(); await p.keyboard.type('המחירון החדש'); await p.locator('button.dark', { hasText: 'סיום עריכה' }).click(); await shot('files-write')
    await p.getByRole('button', { name: 'שליחה', exact: true }).click(); await p.waitForTimeout(400); await shot('files-plan'); await p.locator('.planEnd .dark, dialog .dark').first().click(); await p.waitForTimeout(300); if (await p.locator('dialog .dark').count()) await p.locator('dialog .dark').click()
    const m = await until(() => k.sent.find((x) => x.subject === 'המחירון החדש'), 'the campaign'), file = (await (await p.request.get(url + '/api/state')).json()).files[0], to = `egoz+${file.code}@${DOMAIN}`, subject = 'שלחו לי את ״מחירון״'
    assert.deepEqual(Buffer.from(m.attachments[0].content, 'base64'), PDF); ok('the mail went out with the file attached')
    await arrive({ from: 'miriam@post.example', name: 'מרים כהן', subject }, to); const got = await until(() => k.sent.find((x) => x.to === 'miriam@post.example' && x.attachments && x !== m), 'the file'); assert.deepEqual(Buffer.from(got.attachments[0].content, 'base64'), PDF); ok('a subscriber asked and got the same bytes')
    await arrive({ from: 'guest@post.example', name: 'אורחת', subject }, to); const q = await until(() => k.sent.find((x) => x.to === 'guest@post.example'), 'the question'); assert.ok(!q.attachments); await arrive({ from: 'guest@post.example', subject: 'Re: ' + q.subject, text: 'כן' }, q.replyTo.email ?? q.replyTo); await until(() => k.sent.find((x) => x.to === 'guest@post.example' && x.attachments), 'the file after an answer'); ok('a stranger answered once and then got it')
    await p.goto(url + '/#/files'); await p.locator('.shared .rowMain').click(); await p.locator('.requests').getByText('guest@post.example').first().waitFor(); await p.waitForTimeout(300); await shot('files'); ok('the owner sees who received it'); assert.equal((await (await p.request.get(url + '/api/state')).json()).subscribers.length, 1)
    await p.goto(url + '/#/domain'); await p.locator('.laibyKnob').click(); await p.locator('.laibyPanel textarea').fill('חברי את ' + D); await p.keyboard.press('Enter'); await p.locator('.hers .record').first().waitFor(); assert.equal(await p.locator('.hers .record').count(), 3); ok('Laiby opened the domain and gave its records'); await p.getByText('ממתין לרשומות').waitFor(); await p.waitForTimeout(400); await shot('laiby-dns'); await p.locator('.laibyKnob').click(); await shot('domain-waiting')
    zone['TXT _laiby.' + D] = [[(await (await p.request.get(url + '/api/state')).json()).studio.own.lines[0].value]]; await p.getByRole('button', { name: 'בדיקת הרשומות' }).click(); await p.locator('.joinHero').getByText('egoz@' + D).waitFor(); await shot('domain-active'); ok('the domain is connected')
    await arrive({ from: 'dan@post.example', name: 'דן' }, 'egoz@' + D); await until(() => k.sent.find((x) => x.to === 'dan@post.example' && x.from.email === 'egoz@' + D), 'reply from the new domain'); ok('people join and are answered on the new domain')
    assert.deepEqual(errors, []); ok('no errors in the browser')
  } catch (e) { console.error('FAILED', e); if (out) await shot('failed'); process.exitCode = 1 }
  await b.close(); await web.close(); await k.db.close()
})()
