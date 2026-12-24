import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { cpuTimer } from '../helpers/cpu.ts';
import { decodeBytes, NulInTextError } from '../../src/domain/import/decode.ts';
import { parseCsvText, parseCsvIsolated, sniffDelimiter, ImportParseError } from '../../src/domain/import/parseCsv.ts';
import { normaliseEmail } from '../../src/domain/import/normalise.ts';
import { safeCell, toCsv } from '../../src/lib/csvExport.ts';
import { reviewDigest, canonicalJson } from '../../src/lib/reviewDigest.ts';
import { hmacCurrent, hmacAll, missingKeyIds } from '../../src/lib/contactHmac.ts';
import { readReply } from '../../src/lib/hebrew.ts';

const L = { maxRows: 5, maxColumns: 4, maxCellChars: 20 };
// "שם,אימייל\nדוד,a@b.co" encoded as Windows-1255 (shin=f9 final-mem=ed ; aleph=e0 ...)
const WIN1255 = Buffer.concat([Buffer.from([0xf9, 0xed]), Buffer.from(',email\n'), Buffer.from([0xe3, 0xe5, 0xe3]), Buffer.from(',a@b.co\n')]);

describe('decode', () => {
  it('Windows-1255 fixture decodes to Hebrew and is reported as such', () => {
    const d = decodeBytes(WIN1255);
    assert.equal(d.encoding, 'windows-1255');
    assert.ok(d.text.startsWith('שם,email'));
    assert.ok(d.text.includes('דוד'));
  });
  it('UTF-8 with BOM, UTF-16LE with BOM', () => {
    assert.deepEqual(decodeBytes(Buffer.concat([Buffer.from([0xef, 0xbb, 0xbf]), Buffer.from('a@b.co')])), { text: 'a@b.co', encoding: 'utf-8', exact: true });
    const u16 = Buffer.concat([Buffer.from([0xff, 0xfe]), Buffer.from('a@b.co', 'utf16le')]);
    assert.deepEqual(decodeBytes(u16), { text: 'a@b.co', encoding: 'utf-16le', exact: true });
  });
  it('a NUL byte is refused, other C0 controls are stripped (QA M-3)', () => {
    assert.throws(() => decodeBytes(Buffer.from('a@b.co,Da\u0000na', 'utf8')), NulInTextError);
    assert.equal(decodeBytes(Buffer.from('a@b.co\u0007', 'utf8')).text, 'a@b.co');
  });
  it('strips bidi marks and normalises NFC', () => {
    assert.equal(decodeBytes(Buffer.from('‎a@b.co‮', 'utf8')).text, 'a@b.co');
  });
});

describe('parseCsv', () => {
  it('parses, sniffs semicolons', async () => {
    const t = await parseCsvText('email;name\na@b.co;X\n', L);
    assert.equal(t.delimiter, ';'); assert.deepEqual(t.rows, [['a@b.co', 'X']]);
  });
  it('the delimiter is sniffed outside quotes only (AppSec L-4)', () => {
    assert.equal(sniffDelimiter('"a;b;c;d",e,f\n1,2,3'), ',');
  });
  it('limits: rows, columns, cell, empty, malformed', async () => {
    const code = async (s: string) => { try { await parseCsvText(s, L); return 'ok'; } catch (e) { return (e as ImportParseError).code; } };
    assert.equal(await code('a\n1\n2\n3\n4\n5\n6\n'), 'too_many_rows');
    assert.equal(await code('a,b,c,d,e\n'), 'too_many_columns');
    assert.equal(await code(`a\n${'x'.repeat(21)}\n`), 'cell_too_large');
    assert.equal(await code('   \n'), 'empty_file');
    assert.equal(await code('a,b\n"unterminated,1\n'), 'malformed_csv');
  });
  it('a headerless file keeps its first address as DATA (QA m4)', async () => {
    const t = await parseCsvText('first@lists.example\nsecond@lists.example\n', L);
    assert.equal(t.headerless, true); assert.deepEqual(t.headers, ['email']); assert.equal(t.rows.length, 2);
    const two = await parseCsvText('first@lists.example,Dana\n', L);
    assert.deepEqual(two.headers, ['A', 'B']);
  });
  it('EARLY CAP: 2.5M rows is refused fast and never fully materialised (AppSec H-2)', async () => {
    const big = `email\n${'a\n'.repeat(2_500_000)}`;
    const cost = cpuTimer();
    await assert.rejects(parseCsvText(big, { maxRows: 50_000, maxColumns: 20, maxCellChars: 320 }), { code: 'too_many_rows' });
    // Was `< 4000`: a whole-file chunk parsed every row first (2.6 s here, linear in the file) and the
    // bound only looked flaky. Fed in slices the refusal takes ~75 ms whatever the size; 1500 ms of
    // CPU still fails the old behaviour at 2.5M rows, and a busy machine does not count.
    const ms = cost(); assert.ok(ms < 1500, `cost ${ms} ms`);
  });
  it('EARLY CAP does not scale with the file: 10x the rows is not ~10x the time', async () => {
    const lim = { maxRows: 50_000, maxColumns: 20, maxCellChars: 320 };
    const time = async (n: number) => { const t = `email\n${'a\n'.repeat(n)}`; const cost = cpuTimer();
      await assert.rejects(parseCsvText(t, lim), { code: 'too_many_rows' }); return cost(); };
    await time(60_000);                                    // warm-up
    const small = await time(500_000), large = await time(5_000_000);
    assert.ok(large < small * 4 + 200, `500k rows ${Math.round(small)} ms, 5M rows ${Math.round(large)} ms`);
  });
  it('the parser feed never splits a surrogate pair, so non-BMP text survives the slicing', async () => {
    const { feedSlices, CSV_FEED_CHARS } = await import('../../src/domain/import/parseCsv.ts');
    const s = 'a'.repeat(9) + '😀' + 'b'.repeat(9);       // the emoji's high half is unit 10
    const parts = [...feedSlices(s, 10)];
    assert.equal(parts.join(''), s);
    for (const p of parts) assert.ok(!/[\uD800-\uDBFF]$/.test(p), `slice ends in a high surrogate: ${JSON.stringify(p)}`);
    const head = 'email,name\nx@lists.example,';             // the emoji's high half lands on the last unit of the first 64 KiB slice
    const fill = 'ש'.repeat(CSV_FEED_CHARS - 1 - head.length);
    assert.equal((head + fill).length, CSV_FEED_CHARS - 1);
    const t = await parseCsvText(`${head}${fill}😀z\n`, { maxRows: 10, maxColumns: 5, maxCellChars: 70_000 });
    assert.equal(t.rows[0]![1], fill + '😀z');
  });
  it('ISOLATED: the worker returns the table, and is TERMINATED at the deadline (parse_timeout)', async () => {
    const ok = await parseCsvIsolated('email\na@b.co\n', L, 5000);
    assert.deepEqual(ok.rows, [['a@b.co']]);
    // 2M lines (4 MB) take ~4 s to parse un-deadlined here, so a 30 ms deadline must cut it. It was 10M
    // lines (20 MB): the input is copied to the worker BEFORE the deadline timer starts, and under the
    // full suite's load that copy alone passed 1 s (3.4 s seen), so the bound measured the copy, not
    // the termination. Known limit: that copy is linear in the upload and bounded only by the upload cap.
    const hostile = `email\n${'x,'.repeat(2_000_000)}\n`.replace(/,/g, '\n');
    const cost = cpuTimer();
    await assert.rejects(parseCsvIsolated(hostile, { maxRows: 1e9, maxColumns: 20, maxCellChars: 320 }, 30), { code: 'parse_timeout' });
    const ms = cost(); assert.ok(ms < 1000, `cost ${ms} ms`);   // the worker's own time is in it
  });
});

describe('normaliseEmail', () => {
  it('accepts and lowercases', () => assert.deepEqual(normaliseEmail(' Mailto:<A.B@Example.CO.il> '), { ok: true, email: 'a.b@example.co.il' }));
  it('rejects the junk', () => {
    for (const bad of ['', 'a', 'a@b', 'a@@b.co', 'a b@c.co', '"x"@b.co', 'a@[1.2.3.4]', 'a@b.c', '.a@b.co', 'a..b@b.co', `${'x'.repeat(65)}@b.co`]) {
      assert.equal(normaliseEmail(bad).ok, false, bad);
    }
  });
});

describe('csv export is formula-safe', () => {
  for (const ch of ['=', '+', '-', '@', '\t', '\r']) {
    it(`prefixes ${JSON.stringify(ch)}`, () => assert.ok(safeCell(`${ch}cmd`).replace(/^"/, '').startsWith("'")));
  }
  it('also after leading space or a bidi mark', () => {
    assert.ok(safeCell(' =1+1').startsWith("' "));
    assert.ok(safeCell('‏=1').startsWith("'"));
  });
  it('quotes and escapes; leaves ordinary text alone', () => {
    assert.equal(safeCell('a"b'), '"a""b"'); assert.equal(safeCell('שלום'), 'שלום');
    assert.ok(toCsv(['e'], [['=x']]).includes("'=x"));
  });
});

describe('reviewDigest and contactHmac', () => {
  it('digest is key-order independent and changes with any field', () => {
    assert.equal(reviewDigest('k', { a: 1, b: 2 }), reviewDigest('k', { b: 2, a: 1 }));
    assert.notEqual(reviewDigest('k', { a: 1 }), reviewDigest('k', { a: 2 }));
    assert.notEqual(reviewDigest('k', { a: 1 }), reviewDigest('j', { a: 1 }));
    assert.equal(canonicalJson({ b: undefined, a: [1, { z: 1, y: 2 }] }), '{"a":[1,{"y":2,"z":1}]}');
  });
  const k1 = Buffer.alloc(32, 1).toString('base64'); const k2 = Buffer.alloc(32, 2).toString('base64');
  it('hmac is case-insensitive, per key, and lookups cover every key', () => {
    const ring = { keys: { k1, k2 }, currentKeyId: 'k2' };
    assert.equal(hmacCurrent(ring, 'A@B.co').keyId, 'k2');
    assert.deepEqual(hmacCurrent(ring, 'A@B.co').hmac, hmacCurrent(ring, ' a@b.CO ').hmac);
    const all = hmacAll(ring, 'a@b.co');
    assert.equal(all.length, 2); assert.notDeepEqual(all[0]!.hmac, all[1]!.hmac);
    assert.deepEqual(missingKeyIds({ keys: { k2 }, currentKeyId: 'k2' }, ['k1', 'k2']), ['k1']);
  });
});

describe('readReply not_requested', () => {
  it('reads the closed set; unsubscribe still wins; others unchanged', () => {
    assert.equal(readReply('לא ביקשתי'), 'not_requested');
    assert.equal(readReply('לא ביקשתי!\n> quoted'), 'not_requested');
    assert.equal(readReply('הסר'), 'unsubscribe');
    assert.equal(readReply('כן'), 'affirmative');
    assert.equal(readReply('לא ביקשתי כן'), 'unreadable');
  });
});
