/**
 * Designed email, the pure half: what a design may contain, what each reader gets, and that the HTML can hold nothing
 * the platform did not write. Every starter design is rendered and linted here: one the send gate refuses cannot ship.
 */
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { conditionalFacts, designBodyText, designLintHtml, reusableDesign } from '../../src/domain/design/content.ts';
import { designFromText } from '../../src/domain/design/fromText.ts';
import { GALLERY, sampleWordsIn } from '../../src/domain/design/gallery.ts';
import { inlineHtml, inlineText } from '../../src/domain/design/markup.ts';
import { BLOCK_TYPES, parseDesign, safeUrl, type EmailDesign } from '../../src/domain/design/model.ts';
import { cleanName, fieldsWithoutFallback, personalise } from '../../src/domain/design/personalize.ts';
import { renderDesignHtml, renderDesignText, type RenderContext } from '../../src/domain/design/render.ts';
import { onTint, PALETTE_IDS, themeFor } from '../../src/domain/design/theme.ts';
import { applyAdvertisingLabel, lintBroadcast, type LintInput } from '../../src/domain/broadcast/filterLint.ts';

const G1 = '11111111-1111-4111-8111-111111111111', F1 = '22222222-2222-4222-8222-222222222222';
const AROUND = { brandName: 'חנות הספרים', replyAddress: 'owner@shop.example' };
const ctx = (o: Partial<RenderContext> = {}): RenderContext => ({ ...AROUND, person: { name: 'משה כהן' }, groupIds: new Set(), ...o });
const design = (blocks: unknown[], o: Record<string, unknown> = {}): EmailDesign => {
  const r = parseDesign({ version: 1, palette: 'navy', blocks, ...o });
  assert.ok(r.ok, JSON.stringify(r));
  return r.design;
};
const PICTURE = { pictureId: '33333333-3333-4333-8333-333333333333', sha256: 'a'.repeat(64), width: 800, height: 400, bytes: 90_000, kind: 'jpeg', alt: 'ALT' };
const EVERY = [
  { type: 'hero', kicker: 'K', title: 'T', subtitle: 'S' }, { type: 'heading', text: 'H' }, { type: 'text', text: 'X' },
  { type: 'list', style: 'number', items: ['one', 'two'] }, { type: 'button', label: 'B', action: 'link', url: 'https://shop.example/a?b=1&c=2' },
  { type: 'button', label: 'R', action: 'reply', replySubject: 'Q' }, { type: 'callout', title: 'C', text: 'D' },
  { type: 'product', title: 'P', description: 'E', price: '49', oldPrice: '69', note: 'N' }, { type: 'coupon', title: 'O', code: 'ZX10', note: '' },
  { type: 'event', title: 'V', date: 'D1', time: 'T1', place: 'L1', note: '' }, { type: 'columns', columns: [{ title: 'A1', text: 'A2' }, { title: '', text: 'B2' }] },
  { type: 'quote', text: 'U', author: 'W' }, { type: 'divider' }, { type: 'spacer', size: 'small' }, { type: 'file', fileId: F1, name: 'F.pdf', sizeText: '1MB', requestAddress: 'r@x.example' },
  { type: 'picture', picture: PICTURE, size: 'full', caption: 'CAP', url: '' }, { type: 'pictureText', picture: PICTURE, side: 'end', title: 'PT', text: 'PX', url: '' },
  { type: 'prices', title: 'PL', rows: [{ name: 'N1', note: 'N2', price: '33' }, { name: 'N3', note: '', price: '' }] }, { type: 'details', title: 'DT', rows: [{ label: 'L2', value: 'V2' }, { label: '', value: 'V3' }] },
  { type: 'steps', title: 'ST', rows: [{ title: 'S1', text: 'S2' }, { title: 'S3', text: '' }] }, { type: 'stats', rows: [{ value: '77', label: 'SL' }] },
  { type: 'hero', title: 'HF', kicker: 'HK', subtitle: 'HS', look: 'frame', picture: PICTURE }, { type: 'hero', title: 'HI', look: 'side', band: 'tint' }, { type: 'hero', title: 'HL', look: 'light' },
];
const lintInput = (d: EmailDesign, subject: string): LintInput => ({
  subject: applyAdvertisingLabel(subject, true), bodyText: designBodyText(d, AROUND), bodyHtml: designLintHtml(d, AROUND), replyAddress: AROUND.replyAddress,
  designed: true, attachmentBytes: [], advertisingLabelRequired: true, senderIdentification: 'חנות הספרים', linkAllowlist: ['shop.example'], attachmentMaxBytes: 1_000_000,
  footerText: `חנות הספרים\nלהסרה מרשימת התפוצה: שלחו הודעה ריקה לכתובת cust-shop+unsub-${'c'.repeat(26)}@mg.swenlly.test`,
});

describe('design: the model', () => {
  it('rebuilds every block type from known keys only', () => {
    const d = design(EVERY.map((b) => ({ ...b, html: '<b>x</b>', onclick: 'x' })));
    assert.deepEqual([...new Set(d.blocks.map((b) => b.type))].sort(), [...BLOCK_TYPES].sort());
    assert.doesNotMatch(JSON.stringify(d), /onclick|<b>/);
    assert.deepEqual(parseDesign(JSON.parse(JSON.stringify(d))), { ok: true, design: d }, 'a stored design parses back to itself');
    assert.equal(new Set(d.blocks.map((b) => b.id)).size, d.blocks.length);
  });
  it('refuses with the path of the bad field', () => {
    const err = (blocks: unknown, o: object = {}) => { const r = parseDesign({ blocks, ...o }); return r.ok ? 'ok' : `${r.error.path}:${r.error.code}`; };
    assert.equal(err([]), 'blocks:required');
    assert.equal(err([{ type: 'html', html: 'x' }]), 'blocks.0.type:unknown_block');
    assert.equal(err([{ type: 'divider' }, { type: 'hero', title: ' ' }]), 'blocks.1.title:required');
    assert.equal(err([{ type: 'button', label: 'a', action: 'link', url: 'javascript:alert(1)' }]), 'blocks.0.url:invalid');
    assert.equal(err([{ type: 'text', text: '{{swenlly:file:x}}' }]), 'blocks.0.text:reserved_token');
    assert.equal(err([{ type: 'text', text: '{{sw\u200Benlly:file:x}}' }]), 'blocks.0.text:reserved_token');
    assert.equal(err([{ type: 'text', text: 'x'.repeat(5001) }]), 'blocks.0.text:too_long');
    assert.equal(err(Array(61).fill({ type: 'divider' })), 'blocks:too_many');
    assert.equal(err([{ type: 'divider' }], { accent: 'red;}' }), 'accent:invalid');
    assert.equal(err([{ type: 'divider', showTo: { groupId: 'nope' } }]), 'blocks.0.showTo.groupId:invalid');
    for (const junk of [null, 1, 'x', [], { blocks: 'x' }, { blocks: [null] }, { blocks: [[]] }]) assert.equal(parseDesign(junk).ok, false);
  });
  it('takes only plain web addresses', () => {
    for (const ok of ['https://a.example', 'http://a.example/x?y=1&z=%20']) assert.equal(safeUrl(ok), ok);
    for (const bad of ['javascript:alert(1)', 'data:text/html,x', '//a.example', 'https://u:p@a.example', 'https://localhost', 'https://a.example/"onx', 'https://a.example/<', 'https://a b.example', '']) assert.equal(safeUrl(bad), null, bad);
  });
});

describe('design: names', () => {
  it('uses the name, the fallback, or leaves no gap', () => {
    assert.equal(personalise('שלום {שם}, מה נשמע', { name: 'משה כהן' }), 'שלום משה כהן, מה נשמע');
    assert.equal(personalise('שלום {שם פרטי|לכם},', { name: 'משה כהן' }), 'שלום משה,');
    assert.equal(personalise('שלום {שם|לכם},', { name: null }), 'שלום לכם,');
    assert.equal(personalise('שלום {שם},', { name: null }), 'שלום,');
    assert.equal(personalise('שלום {שם|לכם},', null), 'שלום {שם|לכם},');
    assert.deepEqual(fieldsWithoutFallback('{שם} {שם|x} {שם פרטי}'), ['{שם}', '{שם פרטי}']);
  });
  it('a name is an outsider\'s text: links, markup, braces and line breaks do not survive', () => {
    for (const bad of ['https://evil.example', 'www.evil.example', 'evil.com', 'a@b.example', '12345678', '', '  ', '\u200B']) assert.equal(cleanName(bad), null, bad);
    assert.equal(cleanName('משה\r\nBcc: x'), 'משה Bcc: x');
    assert.equal(cleanName('<b>{{משה}}</b> **'), 'bמשה/b');
    assert.equal([...cleanName('א'.repeat(90))!].length, 40);
    const html = renderDesignHtml({ design: design([{ type: 'text', text: 'שלום {שם|לכם}' }]), ctx: ctx({ person: { name: '<img src=x onerror=1>' } }), footerText: 'F' });
    assert.doesNotMatch(html, /<img/);
  });
});

describe('design: what is rendered', () => {
  it('inline styles, and only those; everything else is escaped', () => {
    assert.equal(inlineHtml('**a** <script>', { accent: '#000000' }), '<strong>a</strong> &lt;script&gt;');
    assert.equal(inlineText('**a** ==b== ^^c^^ __d__ ** e'), 'a b c d ** e');
    assert.match(inlineHtml('https://a.example/x.', { accent: '#000000' }), /href="https:\/\/a\.example\/x"[^>]*>https:\/\/a\.example\/x<\/a>\.$/);
  });
  it('holds no script, image, style sheet, class or remote reference, and escapes owner text in every field', () => {
    const evil = '"><script>x</script><img src=q>\'';
    const poison = (v: unknown): unknown => (typeof v === 'string' ? evil : Array.isArray(v) ? v.map(poison) : v && typeof v === 'object' ? Object.fromEntries(Object.entries(v).map(([k, x]) => [k, poison(x)])) : v);
    const blocks = EVERY.map((b) => ({ ...(poison(b) as object), type: b.type, ...('action' in b ? { action: b.action, url: 'https://a.example' } : {}), ...('fileId' in b ? { fileId: F1 } : {}), ...('picture' in b ? { url: '', picture: { ...PICTURE, alt: evil } } : {}) }));
    const html = renderDesignHtml({ design: design(blocks, { preheader: evil }), ctx: ctx({ brandName: evil }), footerText: evil, subject: evil, noticeText: evil });
    assert.deepEqual(new Set([...html.matchAll(/<img src="([^"]*)"/g)].map((m) => m[1])), new Set(['cid:p33333333333343338333333333333333@pictures']), 'only our own pictures, from inside the message');
    assert.doesNotMatch(html.replace(/<img src="cid:[^>]+>/g, ''), /<script|<img|<style|<link|<iframe|\bclass=|url\(|\son\w+=/i);
    assert.equal((html.match(/&lt;script&gt;/g) ?? []).length > 20, true);
  });
  it('both parts say the same words, and the printed address is under the button', () => {
    const d = design(EVERY); const html = renderDesignHtml({ design: d, ctx: ctx(), footerText: 'FOOT' }), text = renderDesignText(d, ctx());
    for (const w of ['ZX10', '49', '69', 'T1', 'L1', 'A2', 'B2', 'one', 'two', 'https://shop.example/a?b=1', AROUND.replyAddress, 'N1', 'N2', 'N3', '33', 'L2', 'V2', 'V3', 'S1', 'S2', 'S3', '77', 'SL', 'HF', 'HK', 'HI', 'HL']) {
      assert.ok(text.includes(w), `text ${w}`); assert.ok(html.includes(w), `html ${w}`);
    }
    assert.match(html, /mailto:owner@shop\.example/);
    assert.ok(html.indexOf('FOOT') > html.lastIndexOf('B2'), 'the locked footer comes last');
  });
  it('a block for one group reaches that group only, in both parts', () => {
    const d = design([{ type: 'text', text: 'ALL' }, { type: 'text', text: 'ONLYIN', showTo: { groupId: G1, mode: 'in' } }, { type: 'text', text: 'ONLYOUT', showTo: { groupId: G1, mode: 'not_in' } }]);
    for (const render of [(c: RenderContext) => renderDesignText(d, c), (c: RenderContext) => renderDesignHtml({ design: d, ctx: c, footerText: 'F' })]) {
      const inside = render(ctx({ groupIds: new Set([G1]) })), outside = render(ctx());
      assert.ok(inside.includes('ONLYIN') && !inside.includes('ONLYOUT'));
      assert.ok(outside.includes('ONLYOUT') && !outside.includes('ONLYIN'));
    }
    assert.deepEqual(conditionalFacts(d, new Set()), { onlyConditional: false, missingGroups: [G1] });
    assert.equal(reusableDesign(d).droppedConditions, 2);
  });
  it('every palette and any owner colour keeps readable contrast (4.5:1) on its own backgrounds', () => {
    const lum = (hex: string): number => { const c = [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16) / 255).map((v) => (v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4)); return 0.2126 * c[0]! + 0.7152 * c[1]! + 0.0722 * c[2]!; };
    const ratio = (a: string, b: string): number => { const [x, y] = [lum(a), lum(b)].sort((p, q) => q - p); return (x! + 0.05) / (y! + 0.05); };
    for (const palette of PALETTE_IDS) for (const accent of [null, '#ffff00', '#ffffff', '#00ff88', '#123456']) {
      const t = themeFor(palette, accent) as unknown as Record<string, string>;
      assert.ok(ratio(t['accent']!, '#ffffff') >= 4.5, `${palette} ${accent} ${t['accent']}`);
      // On paper and in a tinted section, on both grounds of each.
      for (const [where, x] of [['paper', t], ['section', onTint(themeFor(palette, accent)) as unknown as Record<string, string>]] as const)
        for (const role of ['accent', 'ink', 'muted']) for (const ground of ['card', 'tint']) assert.ok(ratio(x[role]!, x[ground]!) >= 4.5, `${palette} ${accent} ${where}: ${role} on ${ground}`);
    }
  });
});

describe('design: the starters and "design this for me"', () => {
  it('every starter is distinct and passes the filter check; only sample words left in it are pointed out', () => {
    for (const g of GALLERY) assert.deepEqual(lintBroadcast(lintInput(g.design, g.subject)).findings.filter((f) => f.rule !== 'L-15').map((f) => `${f.rule} ${f.message}`), [], g.key);
    // Only a design that states no fact at all may be sent as it stands.
    const silent = GALLERY.filter((g) => !lintBroadcast(lintInput(g.design, g.subject)).findings.some((f) => f.rule === 'L-15')).map((g) => g.key);
    assert.deepEqual(silent, ['feedback']);
    // Drafts and templates made from the first fifteen still hold their old words.
    for (const old of ['שם המוצר הראשון', 'כתובת מלאה'].map((w) => `מקום: ${w}`)) assert.ok(sampleWordsIn(old).length > 0, old);
    const real = design([{ type: 'text', text: 'הנושא השני שעל סדר היום, ועדכון ראשון מהשטח. כתבו לנו.' }, { type: 'event', title: 'ערב לימוד', date: 'יום שלישי', time: '20:00', place: 'רחוב הרב קוק 3' }]);
    assert.ok(!lintBroadcast(lintInput(real, 'ערב')).findings.some((f) => f.rule === 'L-15'), 'ordinary words are not samples');
  });
  it('samples left in stop a real send, counted and named; a template, a test and the words of older designs are only told', () => {
    const l15 = (i: LintInput) => lintBroadcast(i).findings.find((f) => f.rule === 'L-15');
    const g = GALLERY.find((x) => x.key === 'price-list')!, r = lintBroadcast(lintInput(g.design, g.subject)), f = l15(lintInput(g.design, g.subject))!;
    assert.equal(f.severity, 'block'); assert.equal(r.sendable, false);
    assert.ok((f.detail!['places'] as number) > (f.detail!['samples'] as string[]).length, 'a price that waits in several rows is counted in each');
    for (const w of ['שם הפריט', '00 ₪', 'מספר הטלפון שלכם']) assert.ok(f.message.includes(`"${w}`) || f.message.includes(w), w);
    assert.match(f.message, new RegExp(`נשארו בהודעה ${f.detail!['places']} מקומות`));
    const allowed = lintBroadcast({ ...lintInput(g.design, g.subject), samplesAllowed: true });
    assert.equal(allowed.sendable, true); assert.equal(allowed.warnings.some((x) => x.rule === 'L-15'), true);
    const words = (text: string) => l15(lintInput(design([{ type: 'text', text }]), 'נושא'));
    assert.equal(words('יתרון ראשון')!.severity, 'warn');
    assert.equal(words('המחיר 00 ₪')!.severity, 'block'); assert.match(words('המחיר 00 ₪')!.message, /^נשאר בהודעה מקום אחד/);
    assert.equal(l15({ ...lintInput(design([{ type: 'text', text: 'המחיר 00 ₪' }]), 'נושא'), designed: false }), undefined, 'a message the owner typed is theirs');
  });
  it('made to fail: the same check does catch a design that a filter would break', () => {
    const bad = design([{ type: 'text', text: 'שלום {שם}', showTo: { groupId: G1, mode: 'in' } }]);
    const r = lintBroadcast({ ...lintInput(bad, 'נושא'), conditional: conditionalFacts(bad, new Set([G1])) });
    assert.deepEqual(r.findings.map((f) => f.rule).sort(), ['L-13', 'L-14']);
    assert.equal(r.sendable, false);
    assert.equal(lintBroadcast({ ...lintInput(bad, 'נושא'), conditional: { onlyConditional: false, missingGroups: [G1] } }).sendable, false);
  });
  it('plain text becomes blocks without losing a word', () => {
    const body = 'שלום לכולם,\nהגיעו ספרים חדשים.\n\nמה חדש:\n• ספר ראשון\n• ספר שני\n\nלהזמנות:\nhttps://shop.example/new\n\n1. ראשית\n2. שנית';
    const d = design((designFromText({ subject: '[פרסומת] חדש אצלנו', bodyText: body }) as { blocks: unknown[] }).blocks);
    assert.deepEqual(d.blocks.map((b) => b.type), ['hero', 'text', 'heading', 'list', 'button', 'list']);
    const out = renderDesignText(d, ctx());
    for (const w of body.replace(/https?:\S+|[•:\d.]/g, ' ').split(/\s+/).filter(Boolean)) assert.ok(out.includes(w), w);
    assert.ok(!out.includes('[פרסומת]'));
    assert.equal(parseDesign(designFromText({ subject: '', bodyText: Array(400).fill('שורה').join('\n\n') })).ok, true, 'a long text folds instead of failing');
  });
});
