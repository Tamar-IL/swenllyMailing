/**
 * Pictures, the pure half: what counts as one, what is left of it, how a message with pictures reads with and without
 * them, what the filter check says, and that they travel inside the message.
 */
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { threadCpuMs } from '../helpers/cpu.ts';
import { crc32, deflateSync } from 'node:zlib';
import { lintBroadcast, type LintInput } from '../../src/domain/broadcast/filterLint.ts';
import { designBodyText, designLintHtml } from '../../src/domain/design/content.ts';
import { parseDesign, picturesOf, type EmailDesign, type PictureFacts } from '../../src/domain/design/model.ts';
import { cidOf, renderDesignHtml, renderDesignText, type RenderContext } from '../../src/domain/design/render.ts';
import { cleanPicture, PICTURE_LIMITS } from '../../src/domain/pictures/inspect.ts';
import { buildRawMime } from '../../src/adapters/ses/outbound.ts';
import { GPS_WORDS, JPEG, JPEG_WITH_PLACE, png } from '../helpers/pictures.ts';

const facts = (n: number, o: Partial<PictureFacts> = {}): PictureFacts => ({
  pictureId: `${n}${n}${n}${n}${n}${n}${n}${n}-1111-4111-8111-111111111111`, sha256: String(n).repeat(64), width: 1200, height: 675, bytes: 200_000, kind: 'jpeg', ...o,
});
const AROUND = { brandName: 'תיאטרון האור', replyAddress: 'owner@shop.example' };
const ctx = (o: Partial<RenderContext> = {}): RenderContext => ({ ...AROUND, person: { name: 'משה' }, groupIds: new Set(), ...o });
const design = (blocks: unknown[], o: Record<string, unknown> = {}): EmailDesign => {
  const r = parseDesign({ version: 1, palette: 'navy', blocks, ...o }); assert.ok(r.ok, JSON.stringify(r)); return r.design;
};
const WORDS_ENOUGH = { type: 'text', text: 'ביום חמישי בשעה שמונה בערב, באולם המרכזי. הכרטיסים נמכרים בקופה ובטלפון, והכניסה למבוגרים בלבד.' };
const SHOW = design([
  { type: 'hero', kicker: 'מופע חדש', title: 'ויהי אחרי ימי האודישנים', subtitle: 'ערב אחד בלבד', look: 'dark', picture: { ...facts(1), alt: 'במה חשוכה ושני זרקורים' } },
  WORDS_ENOUGH, { type: 'picture', picture: { ...facts(1), alt: 'אותה במה' }, size: 'medium', caption: '', url: 'https://shop.example/show' },
], { logo: facts(2, { width: 300, height: 100, bytes: 9_000, kind: 'png' }) });
const lintInput = (d: EmailDesign, over: Partial<LintInput> = {}): LintInput => ({
  subject: '[פרסומת] הזמנה למופע', bodyText: designBodyText(d, AROUND), bodyHtml: designLintHtml(d, AROUND), replyAddress: AROUND.replyAddress,
  designed: true, attachmentBytes: [], advertisingLabelRequired: true, senderIdentification: AROUND.brandName, linkAllowlist: ['shop.example'], attachmentMaxBytes: 1_000_000,
  footerText: `${AROUND.brandName}\nלהסרה מרשימת התפוצה: שלחו הודעה ריקה לכתובת cust-shop+unsub-${'c'.repeat(26)}@mg.swenlly.test`, ...over,
});
const rule = (i: LintInput, id: string) => lintBroadcast(i).findings.find((f) => f.rule === id)?.severity ?? null;

const problem = async (b: Buffer): Promise<string> => { const r = await cleanPicture(b); return r.ok ? 'ok' : r.problem; };
const chunkOf = (type: string, data: Buffer): Buffer => {
  const body = Buffer.concat([Buffer.from(type, 'latin1'), data]), len = Buffer.alloc(4), crc = Buffer.alloc(4);
  len.writeUInt32BE(data.length); crc.writeUInt32BE(crc32(body)); return Buffer.concat([len, body, crc]);
};
/** A PNG around compressed bytes chosen by the test, right or wrong. */
const raw = (width: number, height: number, idat: Buffer, o: { depth?: number; type?: number; interlace?: number; extra?: Buffer } = {}): Buffer => {
  const head = Buffer.alloc(13); head.writeUInt32BE(width, 0); head.writeUInt32BE(height, 4); head.set([o.depth ?? 8, o.type ?? 2, 0, 0, o.interlace ?? 0], 8);
  return Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), chunkOf('IHDR', head), o.extra ?? Buffer.alloc(0), chunkOf('IDAT', idat), chunkOf('IEND', Buffer.alloc(0))]);
};

describe('pictures: what the server accepts', () => {
  it('keeps the picture and nothing else: no place, no comment, nothing after the end', async () => {
    assert.ok(JPEG_WITH_PLACE.includes(GPS_WORDS), 'the control has something to remove');
    const r = await cleanPicture(JPEG_WITH_PLACE); assert.ok(r.ok);
    assert.deepEqual([r.picture.width, r.picture.height, r.picture.contentType], [40, 30, 'image/jpeg']);
    for (const s of [GPS_WORDS, 'Exif', 'secret comment', 'trailing']) assert.ok(!r.picture.bytes.includes(s), s);
    assert.deepEqual(r.picture.bytes, (await cleanPicture(JPEG) as { picture: { bytes: Buffer } }).picture.bytes, 'the picture data itself is untouched');
    const p = await cleanPicture(Buffer.concat([png(40, 30, { text: 'where I live' }), Buffer.from('tail')])); assert.ok(p.ok);
    assert.ok(!p.picture.bytes.includes('where I live') && !p.picture.bytes.includes('tail'));
    assert.deepEqual(p.picture.bytes, png(40, 30));
  });
  it('refuses what is not a JPEG or PNG, is damaged, too big or too small', async () => {
    
    assert.equal(await problem(Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"><script>1</script></svg>')), 'picture_type');
    assert.equal(await problem(Buffer.from('GIF89a........')), 'picture_type');
    assert.equal(await problem(Buffer.alloc(0)), 'picture_type');
    assert.equal(await problem(JPEG.subarray(0, 300)), 'picture_damaged');
    const bent = png(40, 30); bent[bent.length - 20]! ^= 0xff; assert.equal(await problem(bent), 'picture_damaged');
    assert.equal(await problem(png(8, 40)), 'picture_dimensions'); assert.equal(await problem(png(2401, 20)), 'picture_dimensions'); assert.equal(await problem(png(1700, 1700)), 'picture_dimensions');
    const heavy = png(400, 300, { noise: true }); assert.ok(heavy.length > PICTURE_LIMITS.bytes); assert.equal(await problem(heavy), 'picture_too_large');
  });
  it('unpacks to exactly the pixels it declares, with nothing hidden behind them', async () => {
    const W = 40, H = 30, rows = Buffer.alloc((W * 3 + 1) * H), whole = deflateSync(rows);
    assert.equal(await problem(raw(W, H, whole)), 'ok');
    assert.equal(await problem(raw(W, H, deflateSync(Buffer.alloc(1)))), 'picture_damaged', 'one byte is not a picture');
    assert.equal(await problem(raw(W, H, deflateSync(rows.subarray(1)))), 'picture_damaged', 'one byte short');
    assert.equal(await problem(raw(W, H, deflateSync(Buffer.concat([rows, Buffer.from('x')])))), 'picture_damaged', 'one byte over');
    assert.equal(await problem(raw(W, H, Buffer.concat([whole, Buffer.from('HIDDEN')]))), 'picture_damaged', 'words after the compressed pixels');
    assert.equal(await problem(raw(W, H, deflateSync(Buffer.alloc((W * 6 + 1) * H)), { depth: 16 })), 'picture_type', '16 bits a colour');
    assert.equal(await problem(raw(W, H, deflateSync(Buffer.alloc((W * 3 + 1) * H)), { type: 7 })), 'picture_damaged');
    // Interlaced: seven smaller pictures, each with its own rows. 40x30 at three bytes a pixel.
    const pass = [[5, 4], [5, 4], [10, 4], [10, 8], [20, 7], [20, 15], [40, 15]].reduce((n, [w, h]) => n + (w! * 3 + 1) * h!, 0);
    assert.equal(await problem(raw(W, H, deflateSync(Buffer.alloc(pass)), { interlace: 1 })), 'ok');
    assert.equal(await problem(raw(W, H, whole, { interlace: 1 })), 'picture_damaged');
    assert.equal(await problem(raw(W, H, whole, { extra: chunkOf('gAMA', Buffer.from('a secret in a small part')) })), 'picture_damaged');
  });
  it('does not hold up everybody else while it unpacks the largest one', async () => {
    const big = raw(1600, 1250, deflateSync(Buffer.alloc((1600 * 4 + 1) * 1250)), { type: 6 });
    // The longest the loop worked without a break, in this thread's own CPU time: waiting for a turn on a busy machine is not work.
    let longest = 0, last = threadCpuMs(), on = true;
    const beat = (): void => { const now = threadCpuMs(); longest = Math.max(longest, now - last); last = now; if (on) setImmediate(beat); };
    beat(); await new Promise((r) => setImmediate(r)); longest = 0;
    let ticks = 0; const count = (): void => { ticks++; if (on) setImmediate(count); }; count();
    const before = ticks; assert.equal(await problem(big), 'ok'); on = false;
    assert.ok(ticks - before > 1, 'other work ran in between'); assert.ok(longest < 200, `${longest} ms`);
  });
});

describe('pictures: how the message reads', () => {
  it('shows each picture from inside the message, never from an address', () => {
    const html = renderDesignHtml({ design: SHOW, ctx: ctx(), footerText: null });
    const sources = [...html.matchAll(/<img src="([^"]+)"/g)].map((m) => m[1]);
    assert.deepEqual(sources, [`cid:${cidOf(facts(2).pictureId)}`, `cid:${cidOf(facts(1).pictureId)}`, `cid:${cidOf(facts(1).pictureId)}`]);
    assert.doesNotMatch(html, /url\(|background-image|data:/);
    assert.equal(picturesOf(SHOW).length, 2, 'the picture used twice travels once');
    assert.equal((html.match(/<img [^>]*alt="[^"]+"/g) ?? []).length, 3, 'every picture has words');
    assert.match(html, /alt="תיאטרון האור"/, 'the logo reads as the business name');
  });
  it('says everything without them: the words are text, and the plain part describes each picture', () => {
    const blocked = renderDesignHtml({ design: SHOW, ctx: ctx({ pictureSrc: () => null }), footerText: null });
    assert.doesNotMatch(blocked, /<img/);
    for (const s of ['ויהי אחרי ימי האודישנים', 'ערב אחד בלבד', 'במה חשוכה ושני זרקורים', 'https://shop.example/show']) assert.ok(blocked.includes(s), s);
    const text = renderDesignText(SHOW, ctx());
    for (const s of ['[תמונה: במה חשוכה ושני זרקורים]', '[תמונה: אותה במה]', 'ויהי אחרי ימי האודישנים', 'https://shop.example/show']) assert.ok(text.includes(s), s);
  });
  it('needs a description, and refuses a picture that is not described as ours', () => {
    const err = (b: unknown): string => { const r = parseDesign({ blocks: [b] }); return r.ok ? 'ok' : `${r.error.path}:${r.error.code}`; };
    assert.match(err({ type: 'picture', picture: { ...facts(1), alt: ' ' } }), /alt:required$/);
    for (const alt of ['\u200b', '\u2060\u00ad', '\u3164\u115f']) assert.match(err({ type: 'picture', picture: { ...facts(1), alt } }), /alt:required$/, JSON.stringify(alt));
    assert.match(err({ type: 'picture', picture: null }), /picture/);
    assert.match(err({ type: 'picture', picture: { ...facts(1), alt: 'א', pictureId: 'https://evil.example/x.png' } }), /pictureId:invalid$/);
    assert.match(err({ type: 'picture', picture: { ...facts(1), alt: 'א' }, url: 'javascript:alert(1)' }), /url:invalid$/);
  });
  it('a description cannot leave its attribute', () => {
    const html = renderDesignHtml({ design: design([{ type: 'picture', picture: { ...facts(1), alt: '"><img src=x onerror=alert(1)>' } }]), ctx: ctx(), footerText: null });
    assert.equal((html.match(/<img/g) ?? []).length, 1); assert.doesNotMatch(html, /<img src=x/);
  });
});

describe('pictures: the filter check', () => {
  it('L-01 warns about our own and still refuses every other kind', () => {
    assert.equal(rule(lintInput(SHOW), 'L-01'), 'warn'); assert.deepEqual(lintBroadcast(lintInput(SHOW)).blocking.map((f) => f.rule), []);
    const html = designLintHtml(SHOW, AROUND);
    for (const [name, bad] of Object.entries({
      remote: '<img src="https://t.example/p.gif">', data: '<img src="data:image/png;base64,AAAA">', otherCid: '<img src="cid:someone@else">',
      css: '<td style="background-image:url(https://t.example/a.png)">x</td>',
      disguised: html.match(/<img src="cid:[^>]+>/)![0].replace('style="', 'onload="x" style="'),
    })) assert.equal(rule(lintInput(SHOW, { bodyHtml: html + bad }), 'L-01'), 'block', name);
    assert.equal(rule(lintInput(SHOW, { designed: false }), 'L-01'), 'block', 'the same HTML written by hand');
  });
  it('L-01 only mentions a logo: a warning on every message is a warning nobody reads', () => {
    const logo = design([WORDS_ENOUGH], { logo: facts(2) }), r = lintBroadcast(lintInput(logo));
    assert.equal(rule(lintInput(logo), 'L-01'), 'info'); assert.deepEqual([r.warnings.length, r.blocking.length, r.status, r.sendable], [0, 0, 'pass', true]);
    assert.match(r.findings[0]!.message, /לוגו/);
    assert.equal(rule(lintInput(logo, { picturesSupported: false }), 'L-01'), 'block');
    assert.equal(rule(lintInput(design([WORDS_ENOUGH, { type: 'picture', picture: { ...facts(1), alt: 'במה' } }], { logo: facts(2) })), 'L-01'), 'warn');
  });
  it('L-01 refuses them before the send when the provider cannot carry them', () => {
    assert.equal(rule(lintInput(SHOW, { picturesSupported: false }), 'L-01'), 'block');
    assert.equal(rule(lintInput(SHOW, { picturesSupported: true }), 'L-01'), 'warn');
  });
  it('L-02 still refuses a message that is almost only a picture; a description does not count as content', () => {
    const only = design([{ type: 'picture', picture: { ...facts(1), alt: 'תיאור ארוך מאוד '.repeat(10) } }, { type: 'text', text: 'בואו' }]);
    assert.equal(rule(lintInput(only), 'L-02'), 'block');
    assert.equal(rule(lintInput(SHOW), 'L-02'), null);
    const logoOnly = design([{ type: 'text', text: 'הודעה קצרה' }], { logo: facts(2) });
    assert.equal(rule(lintInput(logoOnly), 'L-02'), null, 'a short note under a logo is a short note');
  });
});

describe('pictures: the message on the wire', () => {
  it('carries each one once, inline, in multipart/related beside the HTML that shows it', async () => {
    const html = renderDesignHtml({ design: SHOW, ctx: ctx(), footerText: null });
    const raw = (await buildRawMime({
      to: 'r@shop.example', fromName: 'x', fromAddress: 'broadcast@mg.swenlly.test', replyTo: 'o@shop.example', subject: 'x', textBody: 'טקסט', htmlBody: html, headers: [],
      inlinePictures: picturesOf(SHOW).map((p, i) => ({ cid: cidOf(p.pictureId), filename: `picture-${i}.jpg`, contentType: 'image/jpeg', content: JPEG })),
    }, new Date(0))).toString('latin1');
    assert.match(raw, /multipart\/alternative/); assert.match(raw, /multipart\/related/); assert.doesNotMatch(raw, /multipart\/mixed/);
    for (const p of picturesOf(SHOW)) assert.equal(raw.split(`Content-Id: <${cidOf(p.pictureId)}>`).length + raw.split(`Content-ID: <${cidOf(p.pictureId)}>`).length - 2, 1);
    assert.equal((raw.match(/Content-Disposition: inline/g) ?? []).length, 2);
    assert.doesNotMatch(raw, /Content-Disposition: attachment/);
  });
});
