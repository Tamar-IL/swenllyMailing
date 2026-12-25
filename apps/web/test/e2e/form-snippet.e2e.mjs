/**
 * The code a form is pasted into a site with, in a real browser, on a site that is as unkind to it as we could make it: CSS that
 * hides and enlarges everything, a strict content policy, Hebrew and English pages, a desktop and a phone.
 *
 *   PLAYWRIGHT=/path/to/node_modules/ node --import tsx apps/web/test/e2e/form-snippet.e2e.mjs
 *
 * It needs no database and no server of ours: it makes the code from the source, and stands in for us on a second port, where every
 * request is written down. SHOTS=/some/folder keeps pictures.
 * SABOTAGE=escape puts the owner's words into the script as they are; SABOTAGE=css drops the shadow root's armour. Each must fail.
 */
import { createRequire } from 'node:module';
import { createServer } from 'node:http';
import { readFileSync } from 'node:fs';
import assert from 'node:assert/strict';
import { contentFrom, designOf, FORM_DESIGN_IDS } from '../../../api/src/domain/forms/designs.ts';
import { embedHtml } from '../../../api/src/domain/forms/embed.ts';
import { popupCode } from '../../../api/src/domain/forms/popup.ts';
import { FORM_PAGE_HE } from '../../../api/src/i18n/forms.he.ts';

const { chromium } = createRequire(process.env.PLAYWRIGHT ?? import.meta.url)('playwright');
const { SABOTAGE, SHOTS, ONLY } = process.env;
const axe = readFileSync(createRequire(import.meta.url).resolve('axe-core/axe.min.js'), 'utf8');

// ---- we, as seen from the site --------------------------------------------------------------------
const seen = [];
const ours = createServer((req, res) => {
  let body = ''; req.on('data', (c) => { body += c; });
  req.on('end', () => { seen.push({ method: req.method, url: req.url, cookie: req.headers.cookie, body }); res.setHeader('content-type', 'text/html; charset=utf-8'); res.end('<!doctype html><title>ours</title><p>ours'); });
}).listen(0, '127.0.0.1');
const listening = (s) => new Promise((ok) => (s.listening ? ok() : s.once('listening', ok)));
await listening(ours);
const OURS = `http://127.0.0.1:${ours.address().port}`;

const token = (n) => n.repeat(26);
const LTR = { ...FORM_PAGE_HE, lang: 'en', dir: 'ltr', email: 'Email address', optional: '(optional)', close: 'Close', mailRoute: 'Or without the form: send an empty email to' };
function code(id, over = {}, { t = 'a', words = FORM_PAGE_HE, look = {} } = {}) {
  const c = contentFrom(id, 'חנות אור', false);
  const content = { ...c, ...over, look: { ...c.look, ...over.look }, place: { ...c.place, after: 0, ...over.place } };
  const input = { words, content, look: { palette: content.look.palette, accent: content.look.accent, font: content.look.font, logoSrc: null, pictureSrc: null, ...look }, business: 'חנות אור', fieldKinds: new Map(), url: `${OURS}/f/${token(t)}`, mailAddress: 'shop+subscribe@mg.example', token: token(t) };
  if (content.place.kind === 'embedded') return { html: embedHtml(input, '00000000'), url: input.url };
  const made = popupCode(input, '00000000');
  if (SABOTAGE === 'escape') made.html = made.html.replace(/\\u003c/g, '<').replace(/\\u003e/g, '>').replace(/\\u2028/g, '\u2028');
  if (SABOTAGE === 'css') made.html = made.html.replaceAll("'important'", "''");
  return { ...made, url: input.url };
}

// ---- the site --------------------------------------------------------------------------------------
const HOSTILE = `*{font-size:70px!important;color:red!important;letter-spacing:20px!important;text-transform:uppercase;box-sizing:content-box!important;direction:ltr}
html>*:not(head):not(body),body>*:not(main){display:none!important;opacity:0!important;visibility:hidden!important;transform:rotate(9deg)!important}
dialog,section,form,input,button,label,h2,p,div{display:none!important;position:static!important;background:lime!important;pointer-events:none!important}
main,main *{display:block!important;pointer-events:auto!important}body{transform:translateX(-3px);filter:grayscale(1);height:2600px}html{font-size:4px}.x,.o,.go,.hd{display:none!important}`;
const pages = new Map(); let n = 0;
const site = createServer((req, res) => {
  const p = pages.get(new URL(req.url, 'http://x').pathname);
  if (!p) { res.statusCode = 404; res.end(); return; }
  res.setHeader('content-type', 'text/html; charset=utf-8'); if (p.csp) res.setHeader('content-security-policy', p.csp);
  res.end(p.html);
}).listen(0, '127.0.0.1');
await listening(site);
const SITE = `http://127.0.0.1:${site.address().port}`;
function page(snippets, { dir = 'rtl', css = HOSTILE, csp = null, main = '', where = 'body', path, meta = true } = {}) {
  const at = path ?? `/p${++n}`, all = [snippets].flat().join('\n');
  pages.set(at, { csp, html: `<!doctype html><html dir="${dir}" lang="${dir === 'rtl' ? 'he' : 'en'}"><head><title>site</title>${meta ? '<meta name="viewport" content="width=device-width,initial-scale=1">' : ''}${csp ? '' : `<style>${css}</style>`}${where === 'head' ? all : ''}</head><body><main><a id="first" href="#x">first</a>${main}</main>${where === 'body' ? all : ''}</body></html>` });
  return SITE + at;
}

const browser = await chromium.launch();
let failed = 0, ran = 0;
const ctx = async (o = {}, init) => {
  const c = await browser.newContext({ viewport: { width: 1280, height: 800 }, reducedMotion: 'reduce', ...o });
  if (init) await c.addInitScript(init);
  const p = await c.newPage(); p.setDefaultTimeout(4000); p.errors = []; p.on('pageerror', (e) => p.errors.push(String(e)));
  p.shut = () => c.close(); return p;
};
const PHONE = { viewport: { width: 390, height: 780 }, hasTouch: true, isMobile: true };
async function test(name, fn) {
  if (ONLY && !name.includes(ONLY)) return;
  ran++; const open = [];
  const at = seen.length;
  try { await fn(async (...a) => { const p = await ctx(...a); open.push(p); return p; }, () => seen.slice(at)); for (const p of open) assert.deepEqual(p.errors, [], 'no error on the page'); console.log(`ok    ${name}`); }
  catch (e) { failed++; console.log(`FAIL  ${name}\n      ${String(e.message ?? e).split('\n').slice(0, 6).join('\n      ')}`); }
  for (const p of open) await p.shut().catch(() => {});
}
const shown = (p, i = 0) => p.locator('swenlly-form .o').nth(i);
const count = (p) => p.locator('swenlly-form').count();
const focused = (p) => p.evaluate(() => { let e = document.activeElement; while (e?.shadowRoot) e = e.shadowRoot.activeElement; return e ? `${e.tagName}${e.className ? `.${e.className}` : ''}${e.name ? `#${e.name}` : ''}` : null; });
const later = (ms) => new Promise((r) => setTimeout(r, ms));
const APPEARING = FORM_DESIGN_IDS.filter((id) => !['page', 'embedded'].includes(designOf(id).kind));
const EMBEDDED = FORM_DESIGN_IDS.filter((id) => designOf(id).kind === 'embedded');

// ---- what it is for ---------------------------------------------------------------------------------
for (const [size, options] of [['desktop', {}], ['phone', PHONE]]) for (const dir of ['rtl', 'ltr']) {
  await test(`every design is whole and readable on a hostile ${dir} site (${size})`, async (open, asked) => {
    for (const id of APPEARING) {
      const p = await open(options);
      await p.goto(page(code(id, {}, dir === 'ltr' ? { words: LTR } : {}).html, { dir }));
      const o = shown(p); await o.waitFor();
      if (options === PHONE) assert.equal(await p.evaluate(() => Math.round(visualViewport.width)), await p.evaluate(() => innerWidth), 'the site itself is not wider than the screen');
      if (SHOTS) await p.screenshot({ path: `${SHOTS}/${size}-${dir}-${id}.png` });
      const m = await o.evaluate((el) => {
        const r = el.getBoundingClientRect(), css = (q) => getComputedStyle(el.querySelector(q));
        const over = [...el.querySelectorAll('input:not([name=website]),button,h2,.n')].filter((x) => { const b = x.getBoundingClientRect(); return b.width < 10 || b.left < r.left - 1 || b.right > r.right + 1; }).map((x) => x.className || x.name);
        const go = el.querySelector('.go').getBoundingClientRect();
        return { left: r.left, right: r.right, top: r.top, bottom: r.bottom, vw: innerWidth, vh: innerHeight, h2: css('h2').fontSize, colour: css('.n').color, dir: getComputedStyle(el).direction, spacing: css('h2').letterSpacing, over, go: go.height, wide: el.scrollWidth > el.clientWidth + 1 };
      });
      assert.ok(m.left >= -1 && m.right <= m.vw + 1 && m.top >= -1 && m.bottom <= m.vh + 1, `${id}: inside the screen ${JSON.stringify(m)}`);
      assert.deepEqual([m.over, m.wide], [[], false], id);
      assert.ok(parseFloat(m.h2) < 40 && m.spacing === 'normal' && m.colour !== 'rgb(255, 0, 0)' && m.dir === dir && m.go >= 40, `${id}: untouched by the site ${JSON.stringify(m)}`);
      assert.equal(await p.evaluate(() => getComputedStyle(document.querySelector('main a')).fontSize), '70px', 'nor the site by it');
      assert.deepEqual(await p.context().cookies(), []);
      await p.shut();
    }
    assert.deepEqual(asked(), [], 'and nobody told us it was seen');
  });
}
for (const [size, options] of [['desktop', {}], ['phone', PHONE]]) await test(`every plain HTML form is itself on a hostile site (${size})`, async (open) => {
  // A second one that dresses up what the first one hides.
  const LOUD = `${HOSTILE.split('\n')[0]}form,input,button,label,div,p,br{display:block;background:lime!important;border:5px dashed blue!important;width:auto;margin:33px!important}input{height:8px!important;appearance:none!important}button{display:none}[hidden]{display:block!important}body{letter-spacing:9px;text-transform:uppercase;text-align:center;word-spacing:30px;visibility:visible}`;
  const over = { consentTick: true, intro: 'א\nב', fields: [{ kind: 'name', label: 'שם', required: false }], choice: { label: 'על מה', options: [{ groupId: '11111111-1111-4111-8111-111111111111', label: 'כן' }] } };
  const look = async (id, css) => {
    const p = await open(options); await p.goto(page(code(id, over).html, { css }));
    if (SHOTS) await p.screenshot({ path: `${SHOTS}/${size}-embed-${id}-${css === '' ? 'plain' : css === LOUD ? 'loud' : 'hostile'}.png`, fullPage: true });
    const got = await p.locator('form').evaluate((f) => [f, ...f.querySelectorAll('*:not(br,[hidden],[hidden] *)')].map((e) => {
      const c = getComputedStyle(e), r = e.getBoundingClientRect(), at = f.getBoundingClientRect();
      return [e.localName, e.getAttribute('name') ?? '', c.display, c.color, c.backgroundColor, c.fontSize, c.fontWeight, c.letterSpacing, c.wordSpacing, c.textTransform, c.textAlign, c.direction, c.border, c.margin, c.padding, c.opacity, c.visibility, c.appearance, c.transform, c.pointerEvents, Math.round(r.width), Math.round(r.height), Math.round(r.top - at.top)].join('|');
    }));
    assert.equal(await p.locator('form [name=website]').isVisible(), false, 'the trap for robots is not seen');
    await p.focus('form button'); await p.keyboard.press('Shift+Tab'); await p.keyboard.press('Tab');
    assert.notEqual(await p.locator('form button').evaluate((e) => getComputedStyle(e).outlineStyle), 'none', 'the focus is seen');
    await p.shut(); return got;
  };
  for (const id of EMBEDDED) {
    const plain = await look(id, '');
    for (const css of [HOSTILE, LOUD]) assert.deepEqual((await look(id, css)).map((x, i) => (x === plain[i] ? '' : `${x} WAS ${plain[i]}`)).filter(Boolean), [], id);
  }
});
await test('on a phone, a site made for desktops shows the form as large as any other', async (open) => {
  const sizes = async (p) => {
    const m = await shown(p).evaluate((el) => {
      const r = el.getBoundingClientRect(), z = 390 / document.documentElement.clientWidth, go = el.querySelector('.go').getBoundingClientRect(), x = el.querySelector('.x').getBoundingClientRect(), n = (v) => Math.round(v * z);
      return { width: n(r.width), h2: n(parseFloat(getComputedStyle(el.querySelector('h2')).fontSize)), go: n(go.height), x: n(x.width), inside: r.left > -1 && r.right <= document.documentElement.clientWidth + 1 && r.top > -1 && r.bottom <= innerHeight + 1, wide: el.scrollWidth > el.clientWidth + 1 };
    });
    return m;
  };
  for (const id of APPEARING) {
    const made = code(id, { place: { again: 'always' } }).html, got = [];
    for (const meta of [true, false]) { const p = await open(PHONE); await p.goto(page(made, { css: '', meta })); await shown(p).waitFor(); got.push(await sizes(p)); if (SHOTS) await p.screenshot({ path: `${SHOTS}/phone-${meta ? 'made' : 'desktop'}-${id}.png` }); await p.shut(); }
    const [a, b] = got; assert.ok(b.inside && !b.wide, `${id} ${JSON.stringify(b)}`);
    for (const k of ['width', 'h2', 'go', 'x']) assert.ok(Math.abs(a[k] - b[k]) <= 2, `${id} ${k}: ${JSON.stringify(got)}`);
  }
});
await test('has no fault an accessibility checker knows', async (open) => {
  for (const id of APPEARING) {
    const p = await open(); await p.goto(page(code(id).html, { css: '' })); await shown(p).waitFor();
    await p.evaluate(axe);
    const found = await p.evaluate(() => globalThis.axe.run(document.documentElement, { runOnly: ['wcag2a', 'wcag2aa', 'wcag21aa', 'wcag22aa'] }).then((r) => r.violations.map((v) => `${v.id}: ${v.nodes.map((x) => x.target).join(' ')} ${v.nodes[0].failureSummary}`)));
    assert.deepEqual(found, [], id); await p.shut();
  }
});

// ---- the owner's words, and anybody's -----------------------------------------------------------------
const EVIL = ['</script><script>window.pwned=1</script>', '<!--<script>', '`${window.pwned=1}`', `'"\\'); window.pwned=1; ('`, '<img src=x onerror="window.pwned=1">', 'a\u2028b\u2029c', ']]>&lt;b&gt;', '</style><svg onload=window.pwned=1>'];
await test('whatever the owner wrote is text, wherever it lands', async (open) => {
  for (const evil of EVIL) for (const id of ['welcome', 'topbar']) {
    const p = await open();
    const over = { title: evil, intro: evil, button: evil, consent: `${evil} ${evil}`, consentTick: id === 'welcome', fields: [{ kind: 'name', label: evil, required: false }], choice: { label: evil, options: [{ groupId: '11111111-1111-4111-8111-111111111111', label: evil }] }, place: { not: [evil.toLowerCase()] } };
    await p.goto(page(code(id, over, { look: { logoSrc: 'data:image/png;base64,iVBORw0KGgo=' } }).html, { css: '' })); await shown(p).waitFor();
    const got = await shown(p).evaluate((el) => ({ title: el.querySelector('h2').textContent, button: el.querySelector('.go').textContent, note: el.querySelector('.n').textContent, tags: [...new Set([...el.querySelectorAll('*')].map((x) => x.localName))].sort().join() }));
    assert.deepEqual([got.title, got.button, got.note], [evil, evil, `${evil} ${evil}`]);
    assert.ok(!/script|svg|style/.test(got.tags), got.tags);
    assert.equal(await p.evaluate(() => globalThis.pwned), undefined, evil);
    assert.equal(await p.locator('body > script').count(), 1);
    await p.shut();
  }
});
await test('the same words in the plain HTML form', async (open) => {
  for (const evil of EVIL) {
    const p = await open();
    await p.goto(page(code('sidebar', { title: evil, intro: evil, button: evil, consent: evil, fields: [{ kind: 'name', label: evil, required: false }] }).html, { css: '' }));
    assert.equal(await p.locator('form button').textContent(), evil);
    assert.equal(await p.locator('script,svg,body img').count(), 0); assert.equal(await p.evaluate(() => globalThis.pwned), undefined);
    await p.shut();
  }
});

// ---- a strict policy ------------------------------------------------------------------------------------
await test('a strict policy needs the script by its hash and our address, and nothing else', async (open, asked) => {
  const made = code('welcome');
  const csp = `default-src 'none'; script-src '${made.scriptHash}'; form-action ${OURS}`;
  const p = await open(); await p.goto(page(made.html, { csp })); await shown(p).waitFor();
  assert.equal(await shown(p).evaluate((el) => getComputedStyle(el).position), 'fixed', 'its look is not inline style');
  await p.fill('swenlly-form input[name=email]', 'a@b.example'); await p.click('swenlly-form .go'); await p.waitForURL(`${OURS}/**`);
  assert.equal(asked()[0].method, 'POST');
});
await test('a site whose policy forbids sending elsewhere leads to the form’s own page', async (open, asked) => {
  const made = code('welcome');
  const p = await open(); await p.goto(page(made.html, { csp: `default-src 'none'; script-src '${made.scriptHash}'; form-action 'self'` })); await shown(p).waitFor();
  await p.fill('swenlly-form input[name=email]', 'a@b.example'); await p.click('swenlly-form .go'); await p.waitForURL(`${OURS}/**`);
  assert.deepEqual(asked().map((r) => [r.method, r.url, r.body]), [['GET', `/f/${token('a')}`, '']]);
});
await test('a site that forbids the script still has a link that works', async (open, asked) => {
  const made = code('register', { place: { after: null } });
  const p = await open(); await p.goto(page(made.html, { csp: "default-src 'none'", main: `<a id="join" href="${made.url}">join</a>` }));
  await p.click('#join'); await p.waitForURL(`${OURS}/**`); assert.equal(asked().length, 1);
});

// ---- what is sent ------------------------------------------------------------------------------------------
await test('sends what the page of the form reads, marked as coming without our stamp', async (open, asked) => {
  const p = await open(); await p.goto(page(code('catalogue', { consentTick: true }).html)); await shown(p).waitFor();
  await p.click('swenlly-form .go'); await later(200); assert.equal(asked().length, 0, 'an empty address is stopped by the browser');
  await p.fill('swenlly-form input[name=email]', 'רות@דוגמה.example'.replace(/[^\x00-\x7f]/g, 'x')); await p.fill('swenlly-form input[name=name]', 'רות & "לוי"'); await p.check('swenlly-form input[name=consent]');
  await p.click('swenlly-form .go'); await p.waitForURL(`${OURS}/**`);
  const r = asked()[0], body = new URLSearchParams(r.body);
  assert.deepEqual([r.method, r.url, body.get('name'), body.get('consent'), body.get('website'), body.get('s'), r.cookie], ['POST', `/f/${token('a')}`, 'רות & "לוי"', '1', '', null, undefined]);
  await p.goBack(); await p.reload(); await later(400);
  assert.equal(await count(p), 0, 'and does not ask somebody who answered');
});

// ---- people without a mouse ----------------------------------------------------------------------------------
await test('a window takes the focus, keeps it, and gives it back', async (open) => {
  const made = code('welcome', { place: { after: null } });
  const p = await open(); await p.goto(page(made.html, { css: '', main: `<a id="join" href="${made.url}">join</a>` }));
  await p.evaluate(() => { globalThis.keys = []; document.addEventListener('keydown', (e) => globalThis.keys.push(e.key)); });
  await p.focus('#join'); await p.keyboard.press('Enter'); await shown(p).waitFor();
  assert.equal(await focused(p), 'H2');
  const order = []; for (let i = 0; i < 6; i++) { await p.keyboard.press('Tab'); order.push(await focused(p)); }
  assert.deepEqual(order, ['INPUT#email', 'BUTTON.go', 'A', 'BUTTON.x', 'INPUT#email', 'BUTTON.go']);
  await p.keyboard.press('Shift+Tab'); await p.keyboard.press('Shift+Tab'); assert.equal(await focused(p), 'BUTTON.x');
  await p.keyboard.press('Shift+Tab'); assert.equal(await focused(p), 'A');
  await p.keyboard.press('Shift+Tab'); await p.keyboard.press('Shift+Tab'); await p.keyboard.type('s');
  assert.deepEqual(await p.evaluate(() => globalThis.keys.filter((k) => k !== 'Enter')), [], 'the site’s own shortcuts hear nothing');
  await p.keyboard.press('Escape'); assert.equal(await count(p), 0); assert.equal(await p.evaluate(() => document.activeElement.id), 'join');
});
await test('closes by its button and by the ground around it, and not by a selection dragged out of it', async (open) => {
  const made = code('welcome', { place: { after: null } });
  const p = await open(); await p.goto(page(made.html, { css: '', main: `<a id="join" href="${made.url}">join</a>` }));
  const show = async () => { await p.click('#join'); await shown(p).waitFor(); };
  await show(); await p.click('swenlly-form .x'); assert.equal(await count(p), 0);
  await show(); await p.mouse.click(8, 400); assert.equal(await count(p), 0);
  await show(); await p.fill('swenlly-form input[name=email]', 'aaaa'); const b = await p.locator('swenlly-form input[name=email]').boundingBox();
  await p.mouse.move(b.x + 20, b.y + 10); await p.mouse.down(); await p.mouse.move(5, b.y + 10); await p.mouse.up(); assert.equal(await count(p), 1);
  // Without `showModal` (a browser of 2021): the same window, the same keys.
  await p.keyboard.press('Escape'); await p.evaluate(() => { HTMLDialogElement.prototype.showModal = undefined; }); await show();
  assert.equal(await shown(p).evaluate((el) => getComputedStyle(el).position), 'fixed'); await p.keyboard.press('Shift+Tab'); assert.equal(await focused(p), 'A'); await p.keyboard.press('Tab'); assert.equal(await focused(p), 'BUTTON.x'); await p.keyboard.press('Escape'); assert.equal(await count(p), 0);
});
await test('a corner and a bar take nothing from whoever is reading, and say they are there', async (open) => {
  for (const id of ['cornernote', 'topbar']) {
    const p = await open(); await p.goto(page(code(id, { place: { after: 1 } }).html, { css: '' })); await p.focus('#first'); await shown(p).waitFor();
    assert.equal(await p.evaluate(() => document.activeElement.id), 'first'); await later(400);
    assert.ok((await p.locator('swenlly-form [role=status]').textContent()).length > 3);
    await p.click('swenlly-form .x'); assert.equal(await p.evaluate(() => document.activeElement.id), 'first'); await p.shut();
  }
});
await test('moves only for whoever did not ask for less movement', async (open) => {
  for (const [reducedMotion, name] of [['reduce', 'none'], ['no-preference', 'in']]) { const p = await open({ reducedMotion }); await p.goto(page(code('welcome').html)); await shown(p).waitFor(); assert.equal(await shown(p).evaluate((el) => getComputedStyle(el).animationName), name); await p.shut(); }
});

// ---- when, where, how often -------------------------------------------------------------------------------------
const appears = async (p, url, ms = 500) => { await p.goto(url); await later(ms); return await count(p) > 0; };
const past = (days) => `for (const s of [localStorage]) for (let i = 0; i < s.length; i++) s.setItem(s.key(i), Date.now() - ${days} * 864e5)`;
await test('how often: always, once a visit, after so many days, once', async (open) => {
  const p = await open(); const url = (again, t) => page(code('welcome', { place: { again, days: 14 } }, { t }).html);
  const always = url('always', 'a'), visit = url('visit', 'b'), days = url('days', 'c'), once = url('once', 'd');
  const twice = async (u) => [await appears(p, u), await appears(p, u)];
  assert.deepEqual([await twice(always), await twice(visit), await twice(days), await twice(once)], [[true, true], [true, false], [true, false], [true, false]]);
  const other = await p.context().newPage(); assert.equal(await appears(other, visit), true, 'another visit');
  await p.evaluate(past(13)); assert.equal(await appears(p, days), false); await p.evaluate(past(15)); assert.deepEqual([await appears(p, days), await appears(p, once)], [true, false]);
});
await test('works in a browser that keeps nothing', async (open) => {
  const p = await open({}, () => { for (const k of ['localStorage', 'sessionStorage']) Object.defineProperty(window, k, { get() { throw new DOMException('no', 'SecurityError'); } }); });
  const made = code('welcome', { place: { again: 'days' } });
  assert.equal(await appears(p, page(made.html)), true); await p.click('swenlly-form .x'); await later(300); assert.equal(await count(p), 0);
});
await test('only on the addresses chosen, in Hebrew too, not where excluded, and only on the screens chosen', async (open) => {
  const c = (place) => code('welcome', { place: { again: 'always', ...place } }).html, p = await open(), phone = await open(PHONE);
  const hebrew = page(c({ only: ['/מבצעים'] }), { path: encodeURI('/חנות/מבצעים') });
  assert.equal(await appears(p, hebrew), true);
  const plain = (place, path) => page(c(place), { path });
  assert.equal(await appears(p, plain({ only: ['/sale', '/new'] }, '/New/1')), true); assert.equal(await appears(p, plain({ only: ['/sale'] }, '/other')), false);
  assert.equal(await appears(p, plain({ only: ['/sale'], not: ['/sale/pay'] }, '/sale/pay')), false); assert.equal(await appears(p, `${plain({ only: ['here=1'] }, '/q')}?here=1`), true); assert.equal(await appears(p, `${plain({ only: ['secret'] }, '/h')}#secret`), false);
  const small = page(c({ computer: false })), big = page(c({ phone: false }));
  assert.deepEqual([await appears(p, small), await appears(phone, small), await appears(p, big), await appears(phone, big)], [false, true, true, false]);
  assert.equal(await appears(phone, page(c({ phone: false }), { meta: false })), false, 'a site made for desktops is still seen on a phone');
});
await test('from the first day to the last, by the day in Israel', async (open) => {
  const p = await open(), day = (n) => new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Jerusalem' }).format(Date.now() + n * 864e5);
  const at = (from, until) => appears(p, page(code('welcome', { place: { again: 'always', from, until } }).html));
  assert.deepEqual([await at(day(0), day(0)), await at(day(1), null), await at(null, day(-1)), await at(day(-3), null)], [true, false, false, true]);
});
await test('after seconds, after scrolling, on leaving', async (open) => {
  const c = (place) => page(code('welcome', { place: { after: null, again: 'always', ...place } }).html);
  const p = await open();
  assert.equal(await appears(p, c({ after: 1 }), 500), false); await shown(p).waitFor();
  assert.equal(await appears(p, c({ scroll: 50 })), false); await p.evaluate(() => scrollTo(0, 700)); await later(200); assert.equal(await count(p), 0); await p.evaluate(() => scrollTo(0, 1000)); await shown(p).waitFor();
  assert.equal(await appears(p, c({ leave: true })), false); await p.evaluate(() => document.dispatchEvent(new MouseEvent('mouseout', { clientY: 300, bubbles: true }))); assert.equal(await count(p), 0, 'out of the side is not away');
  await p.evaluate(() => document.dispatchEvent(new MouseEvent('mouseout', { clientY: -2, bubbles: true }))); await shown(p).waitFor();
  await p.keyboard.press('Escape'); await p.evaluate(() => document.dispatchEvent(new MouseEvent('mouseout', { clientY: -2, bubbles: true }))); await later(200); assert.equal(await count(p), 0, 'once on a page');
  const phone = await open(PHONE); assert.equal(await appears(phone, c({ leave: true })), false);
  await phone.evaluate(() => scrollTo(0, 1500)); await later(100); await phone.evaluate(() => scrollTo(0, 1100)); await shown(phone).waitFor();
});
await test('pasted twice it is one, two forms take turns, and it may stand in the head', async (open) => {
  const a = code('welcome', { place: { again: 'always' } }).html, b = code('cornernote', { place: { again: 'always' } }, { t: 'b' }).html;
  const p = await open(); await p.goto(page([a, a, b], { where: 'head' })); await shown(p).waitFor(); await later(2000);
  assert.equal(await count(p), 1); await p.click('swenlly-form .x'); await later(1900); assert.equal(await count(p), 1); assert.match(await shown(p).getAttribute('class'), /k-corner/);
});
await test('a link to the form opens it where it is, whatever the settings, and a new tab stays a new tab', async (open, asked) => {
  const made = code('register', { place: { after: null, computer: false, until: '2020-01-01' } });
  const p = await open(); await p.goto(page(made.html, { css: '', main: `<a id="join" href="${made.url}"><b id="in">join</b></a>` }));
  await later(300); assert.equal(await count(p), 0); await p.click('#in'); await shown(p).waitFor(); assert.equal(asked().length, 0);
  await p.keyboard.press('Escape'); const [tab] = await Promise.all([p.context().waitForEvent('page'), p.click('#join', { modifiers: ['ControlOrMeta'] })]); await tab.waitForLoadState(); assert.equal(asked().length, 1); assert.equal(await count(p), 0);
});

await browser.close(); ours.close(); site.close();
console.log(`${ran - failed} of ${ran} passed`);
if (ran === 0) throw new Error('nothing ran');
process.exit(failed ? 1 : 0);
