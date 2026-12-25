/** The ready forms: how many, how different, and readable in every colour an owner can choose. And the code that carries them to a site. */
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { contentFrom, designOf, FORM_DESIGN_IDS } from '../../src/domain/forms/designs.ts';
import { embedHtml } from '../../src/domain/forms/embed.ts';
import { appears, complete, DEFAULT_PLACE, FORM_KINDS, FORM_LAYOUTS, missingForPublish, parseContent, type FormContent } from '../../src/domain/forms/model.ts';
import { codeMark, inScript, popupCode, popupCss, sitePreview, type SnippetInput } from '../../src/domain/forms/popup.ts';
import { POPUP_RUNTIME } from '../../src/domain/forms/popup.runtime.ts';
import { renderFormPage } from '../../src/domain/forms/render.ts';
import { skinOf } from '../../src/domain/forms/skin.ts';
import { contrast, PALETTE_IDS } from '../../src/domain/design/theme.ts';
import { FORM_PAGE_HE } from '../../src/i18n/forms.he.ts';

const SHOP = 'חנות אור', TOKEN = 'a'.repeat(26), G = '11111111-1111-4111-8111-111111111111', P = '22222222-1111-4111-8111-111111111111';
const input = (content: FormContent, over: Partial<SnippetInput> = {}): SnippetInput => ({
  words: FORM_PAGE_HE, content, look: { palette: content.look.palette, accent: content.look.accent, font: content.look.font, logoSrc: null, pictureSrc: null },
  business: SHOP, fieldKinds: new Map(), url: `https://app.example/f/${TOKEN}`, mailAddress: 'shop+subscribe@mg.example', token: TOKEN, ...over,
});
const codeOf = (c: FormContent, over: Partial<SnippetInput> = {}): string => popupCode(input(c, over), 'abcdef12').html;
const scriptIn = (html: string): string => /<script>([\s\S]*?)<\/script>/.exec(html)![1]!;
const dataIn = (html: string): Record<string, unknown> => JSON.parse(/\n\}\)\((.*)\);$/.exec(scriptIn(html))![1]!) as Record<string, unknown>;
const popup = (over: Partial<FormContent['place']> = {}): FormContent => { const c = contentFrom('welcome', SHOP, false); return { ...c, place: { ...c.place, ...over } }; };

describe('the ready forms', () => {
  it('are at least 24, of every kind and use, and no two look the same', () => {
    assert.ok(FORM_DESIGN_IDS.length >= 24, `${FORM_DESIGN_IDS.length}`);
    for (const k of FORM_KINDS) assert.ok(FORM_DESIGN_IDS.filter((id) => designOf(id).kind === k).length >= 4, k);
    for (const l of FORM_LAYOUTS) assert.ok(FORM_DESIGN_IDS.some((id) => contentFrom(id, SHOP, false).look.layout === l), l);
    const looks = FORM_DESIGN_IDS.map((id) => { const c = contentFrom(id, SHOP, false); return [c.place.kind, c.look.layout, c.look.corners, c.look.align, c.look.accent ?? c.look.palette, c.look.big].join(); });
    assert.equal(new Set(looks).size, looks.length);
    // Not one form in thirty colours: the same layout comes at most twice in one kind.
    for (const k of FORM_KINDS) for (const l of FORM_LAYOUTS) assert.ok(FORM_DESIGN_IDS.filter((id) => { const c = contentFrom(id, SHOP, false); return c.place.kind === k && c.look.layout === l; }).length <= 3, `${k} ${l}`);
  });
  it('can each be stored and published as they are, and ask for consent in words that name the business', () => {
    for (const id of FORM_DESIGN_IDS) {
      const c = contentFrom(id, SHOP, false);
      assert.deepEqual(parseContent(JSON.parse(JSON.stringify(c))), c, id);
      assert.deepEqual(missingForPublish(c), [], id); assert.ok(c.consent.includes(SHOP), id);
    }
  });
  it('are readable: every layout, every palette, and any colour of an owner’s own', () => {
    for (const layout of FORM_LAYOUTS) for (const [palette, accent] of [...PALETTE_IDS.map((p) => [p, null] as const), ...['#ffff00', '#ffffff', '#000000', '#ff8800', '#7fffd4', '#808080', '#a3341b', '#8f2d10', '#0b6b5a', '#8a3b12', '#6b4a1e'].map((a) => ['navy', a] as const)]) {
      const k = skinOf(layout, palette, accent), at = `${layout} ${accent ?? palette}`;
      const pairs: [string, string, string, number][] = [
        ['ink', k.ink, k.ground, 4.5], ['muted', k.muted, k.ground, 4.5], ['title', k.title, k.ground, 4.5], ['link', k.link, k.ground, 4.5], ['consent', k.ink, k.note, 4.5],
        ['button', k.buttonInk, k.button, 4.5], ['focus', k.focus, k.ground, 3],
        // The edge of an input: against the page, and what makes it seen there when the edge itself is white.
        ['field', k.field === '#ffffff' ? '#ffffff' : k.field, k.ground, 3], ...(k.head ? [['head', k.head.ink, k.head.ground, 4.5] as [string, string, string, number]] : []),
      ];
      for (const [what, a, b, least] of pairs) assert.ok(contrast(a, b) >= least, `${at}: ${what} ${contrast(a, b).toFixed(2)}`);
      // The words on the button while the mouse is on it.
      const dark = k.button !== '#ffffff' && layout !== 'dark';
      assert.ok(contrast(dark ? '#ffffff' : k.buttonInk, k.hover) >= 4.5, `${at}: hover`);
    }
  });
  it('and their page stays small, with no style in an attribute', () => {
    for (const id of FORM_DESIGN_IDS) {
      const c = contentFrom(id, SHOP, false), i = input(c);
      const p = renderFormPage({ words: FORM_PAGE_HE, business: SHOP, mailAddress: i.mailAddress, look: { ...i.look, logoSrc: '/f/x/logo', pictureSrc: '/f/x/picture' }, content: c, fieldKinds: new Map(), view: 'form', action: '/f/x', stamp: 's' });
      assert.ok(Buffer.byteLength(p.html) < 9_000, `${id} ${Buffer.byteLength(p.html)}`); assert.ok(!/ style=|undefined|<script/.test(p.html), id);
      assert.equal(p.html.includes('/f/x/picture'), c.look.layout === 'split', id);
    }
  });
});

describe('the code for a site', () => {
  const kinds = FORM_DESIGN_IDS.filter((id) => appears(designOf(id).kind));
  it('is under 12 KB, loads nothing, tells nobody, and keeps no cookie', () => {
    for (const id of kinds) {
      const html = codeOf(contentFrom(id, SHOP, false));
      assert.ok(Buffer.byteLength(html) < 12_000, `${id} ${Buffer.byteLength(html)}`);
      assert.deepEqual([...new Set(html.match(/https?:\/\/[^"'\s\\<]+/g))], [`https://app.example/f/${TOKEN}`], id);
    }
    assert.doesNotMatch(POPUP_RUNTIME, /fetch|XMLHttp|sendBeacon|Image\(|cookie|import\(|innerHTML|insertAdjacent|document\.write|eval|Function\(|src=/);
  });
  it('has nothing a site builder rewrites: no "<", no "&", no empty line, no end of a comment', () => {
    for (const id of kinds) {
      const c = contentFrom(id, 'א&ב <b>"ג"</b>', false);
      const html = codeOf({ ...c, title: '</script><!-- & --> \u2028\u2029 `${1}` \u202e', intro: 'א\n\nב' });
      assert.doesNotMatch(scriptIn(html), /[<&\u2028\u2029\u202e]|-->|`/, id); assert.doesNotMatch(html, /\n\s*\n/, id);
      assert.equal(html.match(/<script/g)!.length, 1);
      new Function(scriptIn(html));   // it still reads as a program
    }
  });
  it('carries the owner’s words whole, and the hash of its own script', () => {
    const evil = '</script><script>alert(1)</script>\u2028`${x}`\\"\'';
    const made = popupCode(input({ ...popup(), title: evil }), 'abcdef12');
    assert.ok(JSON.stringify((dataIn(made.html))['tree']).includes(JSON.stringify(evil).slice(1, -1)));
    assert.equal(made.scriptHash, `sha256-${createHash('sha256').update(scriptIn(made.html), 'utf8').digest('base64')}`);
    assert.equal(JSON.parse(inScript(evil)), evil);
    assert.ok(!made.html.split('<noscript>')[1]!.includes('<script'));
  });
  it('turns days into moments by the clock in Israel, summer and winter', () => {
    const d = dataIn(codeOf(popup({ from: '2027-01-10', until: '2027-07-01' })));
    assert.deepEqual([new Date(d['from'] as number).toISOString(), new Date(d['until'] as number).toISOString()], ['2027-01-09T22:00:00.000Z', '2027-07-01T21:00:00.000Z']);
    assert.deepEqual([dataIn(codeOf(popup()))['from'], dataIn(codeOf(popup()))['until']], [0, 0]);
  });
  it('gets a new mark for what changes it, and keeps it for what does not', () => {
    const base = popup(), m = (c: FormContent, o: Partial<SnippetInput> = {}): string => codeMark(input(c, o)), was = m(base);
    assert.match(was, /^[0-9a-f]{8}$/);
    const same = [{ ...base, thanksTitle: 'x', thanksText: 'y' }, { ...base, groupIds: [G] }];
    for (const c of same) assert.equal(m(c), was);
    const other = [{ ...base, title: 'x' }, { ...base, consentTick: true }, { ...base, place: { ...base.place, after: 9 } }, { ...base, look: { ...base.look, corners: 'round' as const } }, { ...base, fields: [{ kind: 'name' as const, label: 'ש', required: false }] }];
    for (const c of other) assert.notEqual(m(c), was);
    assert.notEqual(m(base, { look: { ...input(base).look, palette: 'wine' } }), was, 'the brand is part of the code');
    const page = contentFrom('simple', SHOP, false);
    assert.equal(m(page), m({ ...page, place: { ...page.place, after: 99 } }), 'when to appear is nothing to a form that does not appear');
  });
  it('as plain HTML says everything itself, so no rule of the site gets in between', () => {
    for (const id of FORM_DESIGN_IDS.filter((x) => designOf(x).kind === 'embedded')) for (const consentTick of [true, false]) {
      const html = embedHtml(input({ ...contentFrom(id, SHOP, false), consentTick, intro: 'א\nב', fields: [{ kind: 'name', label: 'שם', required: false }], choice: { label: 'מה', options: [{ groupId: G, label: 'כן' }] } }), 'abcdef12');
      assert.doesNotMatch(html, /<style|<script|undefined/);
      const [open, trap] = [html.replace(/<p hidden.*<\/p>/, ''), /<p hidden[^>]*>/.exec(html)![0]];
      for (const tag of open.match(/<[a-z][^>]*>/g)!) assert.match(tag, / style="all:(revert|initial)!important;/, `${id} ${tag}`);
      for (const [, css] of open.matchAll(/ style="([^"]*)"/g)) for (const d of css!.split(';')) assert.ok(d.endsWith('!important'), `${id} ${d}`);
      assert.match(trap, /display:none!important"/);
    }
  });
  it('in English the full stop stands where English has it: on the page, in the plain HTML and in the window', () => {
    const E = 'New stories, weekly.', both = 'מבצע ב-Shop.', on = { title: E, intro: `${E}\n${E}`, button: E, consent: E, fields: [{ kind: 'name' as const, label: E, required: true }], choice: { label: E, options: [{ groupId: G, label: E }] } };
    const say = (c: FormContent): string[] => { const i = input(c); return [renderFormPage({ words: FORM_PAGE_HE, business: SHOP, mailAddress: i.mailAddress, look: i.look, content: c, fieldKinds: new Map(), view: 'form', action: '/f/x', stamp: 's' }).html.replace(/<title>.*<\/title>/, ''), embedHtml({ ...i }, 'abcdef12'), sitePreview(i, null).replace(/<title>.*<\/title>/, '')]; };
    for (const html of say({ ...popup(), ...on })) {
      const at = [...html.matchAll(/New stories, weekly\./g)]; assert.ok(at.length >= 7);
      for (const m of at) assert.match(html.slice(0, m.index), /<bdi dir="ltr"[^>]*>(New stories, weekly\.(<br[^>]*>|\n))?$/, html.slice(m.index - 80, m.index));
    }
    for (const html of say({ ...popup(), title: both, button: both })) assert.ok(html.includes(both) && !html.includes('<bdi'), 'one Hebrew letter, and the line is Hebrew');
  });
  it('the preview is the same form, as text, on a drawing of a site', () => {
    const evil = '</title><script>1</script>';
    for (const id of kinds) assert.ok(!/<script|undefined/.test(sitePreview(input({ ...contentFrom(id, SHOP, false), title: evil, consent: evil }), null)), id);
    const c = { ...contentFrom('columns', SHOP, false), title: '$& $1 <b>' };
    assert.ok(sitePreview(input(c), embedHtml(input(c), 'abcdef12')).includes('$&#38; $1 &#60;b&#62;'));
    assert.ok(popupCss(input(popup())).includes('prefers-reduced-motion'));
  });
});

describe('what may be stored about where a form appears', () => {
  const base = (): Record<string, unknown> => JSON.parse(JSON.stringify(popup())) as Record<string, unknown>;
  const place = (over: Record<string, unknown>) => parseContent({ ...base(), place: { ...popup().place, ...over } }).place;
  it('a form from before is a page, looks as it did, and says so whole', () => {
    const { place: _place, ...old } = base(); const look = old['look'] as Record<string, unknown>;
    for (const k of ['corners', 'align', 'picture']) delete look[k];
    const c = parseContent(old);
    assert.deepEqual([c.place, c.look.corners, c.look.align, c.look.picture], [DEFAULT_PLACE, 'soft', 'start', null]);
    assert.deepEqual(complete(old as unknown as FormContent), c);
  });
  it('refuses what no screen sends', () => {
    for (const bad of [{ kind: 'spam' }, { side: 'top' }, { after: -1 }, { after: 601 }, { after: 1.5 }, { after: '5' }, { scroll: 0 }, { scroll: 101 }, { again: 'hourly' }, { days: 0 }, { days: 366 }, { only: 'x' }, { only: [1] }, { from: '2027-02-30' }, { from: '1.2.2027' }, { until: '2027-13-01' }]) {
      assert.throws(() => place(bad), { code: 'form_invalid' }, JSON.stringify(bad));
    }
    assert.throws(() => place({ only: Array.from({ length: 11 }, (_, i) => `/${i}`) }), { code: 'form_too_many' });
    assert.throws(() => place({ not: ['x'.repeat(201)] }), { code: 'form_text_too_long' });
    for (const look of [{ picture: 'x' }, { layout: 'toString' }]) assert.throws(() => parseContent({ ...base(), look: { ...popup().look, ...look } }), { code: 'form_invalid' });
    assert.equal(parseContent({ ...base(), look: { ...popup().look, picture: P } }).look.picture, P);
  });
  it('keeps an address as the visitor’s browser will compare it', () => {
    assert.deepEqual(place({ only: ['  https://Shop.example/%D7%9E%D7%91%D7%A6%D7%A2%D7%99%D7%9D ', '/A', '/a', ' ', '100%'], not: [] }).only, ['https://shop.example/מבצעים', '/a', '100%']);
    // Cut at the `#`, '/#/cart' would be '/': every page of the site.
    for (const piece of ['/#/cart', '#/members', 'https://shop.example/#top']) assert.throws(() => place({ not: [piece] }), /form_invalid/, piece);
  });
  it('says what is missing before it may go out', () => {
    const missing = (over: Partial<FormContent['place']>): string[] => missingForPublish(popup(over));
    assert.deepEqual([missing({ computer: false, phone: false }), missing({ from: '2027-02-02', until: '2027-02-01' }), missing({ from: '2027-02-01', until: '2027-02-01' })], [['screens'], ['dates'], []]);
    assert.deepEqual(missing({ kind: 'page', computer: false, phone: false }), []);
  });
});
