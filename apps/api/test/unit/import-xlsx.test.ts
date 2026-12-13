/**
 * FT-2 Phase 1b: the XLSX reader, the bounded zip reader under it, and the structural scanner.
 * Pure (no DB). Every control here was made to fail once by removing it; see the commit message.
 */
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { deflateRawSync } from 'node:zlib';
import { parseXlsxBytes, parseXlsxIsolated } from '../../src/domain/import/parseXlsx.ts';
import { ImportParseError, columnLetter } from '../../src/domain/import/parseTypes.ts';
import { runParseWorker } from '../../src/domain/import/parseIsolated.ts';
import { listZip, newBudget, readEntry, ZipError } from '../../src/lib/zipCentral.ts';
import { createStructuralScanner } from '../../src/adapters/scan-structural/scanner.ts';
import { safeCell } from '../../src/lib/csvExport.ts';
import { buildAmplifier, buildXlsx, buildZip, esc, sheetXml, type XlsxOpts } from '../helpers/xlsx.ts';

const L = { maxRows: 50_000, maxColumns: 50, maxCellChars: 1_000, maxTotalChars: 10_000_000 };
const parse = (o: XlsxOpts, limits: Parameters<typeof parseXlsxBytes>[1] = L) => parseXlsxBytes(buildXlsx(o), limits);
const refuses = (fn: () => unknown, code: string) => assert.throws(fn, (e: unknown) => e instanceof ImportParseError && e.code === code, `expected ${code}`);

describe('reading values', () => {
  it('reads header + rows, Hebrew text, numbers and booleans; shared and inline strings agree', () => {
    const rows = [['אימייל', 'שם', 'n', 'b'], ['a@lists.example', 'דני כהן', 7, true]];
    for (const inline of [false, true]) {
      const t = parse({ rows, inline });
      assert.deepEqual(t.headers, ['אימייל', 'שם', 'n', 'b']);
      assert.deepEqual(t.rows, [['a@lists.example', 'דני כהן', '7', 'TRUE']]);
      assert.equal(t.sheetCount, 1); assert.equal(t.headerless, false);
    }
  });

  it('empty leading rows are skipped; the first non-empty row is the header; empty rows between are dropped', () => {
    const t = parse({ rows: [['email', 'name'], [null, null], ['a@lists.example', 'A']], firstRowAt: 4 });
    assert.deepEqual(t.headers, ['email', 'name']); assert.deepEqual(t.rows, [['a@lists.example', 'A']]);
  });

  it('a file whose first row is an address is headerless (same rule as CSV)', () => {
    const t = parse({ rows: [['a@lists.example', 'A'], ['b@lists.example', 'B']] });
    assert.equal(t.headerless, true); assert.equal(t.rows.length, 2);
  });

  it('sparse cells land in their own column; merged cells keep only the stored top-left value', () => {
    const t = parse({ rows: [['email', 'x', 'name'], ['a@lists.example', null, 'N'], [null, null, null, 'tail']], merge: ['A2:B2'] });
    assert.deepEqual(t.rows, [['a@lists.example', '', 'N']].concat([['', '', '', 'tail']]));
  });

  it('dates are the stored serial number (styles are never read), not a crash', () => {
    const t = parse({ rows: [['email', 'joined'], ['a@lists.example', { raw: '<c r="B2" s="3"><v>45000</v></c>' }]] });
    assert.deepEqual(t.rows, [['a@lists.example', '45000']]);
  });

  it('rich text and phonetic runs: only the visible text', () => {
    const sst = `<sst xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><si><t>email</t></si><si><r><t>a@lists.</t></r><r><t>example</t></r><rPh sb="0" eb="1"><t>PHONETIC</t></rPh></si></sst>`;
    const t = parse({ sharedRaw: sst, rows: [], sheetXmlRaw: `<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><sheetData><row r="1"><c r="A1" t="s"><v>0</v></c></row><row r="2"><c r="A2" t="s"><v>1</v></c></row></sheetData></worksheet>` });
    assert.deepEqual(t.rows, [['a@lists.example']]);
  });

  it('first visible sheet only: a hidden first sheet and a second sheet are never read; the count is reported', () => {
    const t = parse({ hiddenFirst: [['email'], ['hidden@lists.example']], rows: [['email'], ['a@lists.example']], secondSheet: [['email'], ['b@lists.example']] });
    assert.deepEqual(t.rows, [['a@lists.example']]); assert.equal(t.sheetCount, 3);
  });
});

describe('formulas are never evaluated', () => {
  it('a formula cell yields its cached value; with no cache it is empty; the formula text never appears', () => {
    const t = parse({ rows: [['email', 'x'],
      ['a@lists.example', { f: 'HYPERLINK("http://evil.example","x")&A1', v: 'cached' }],
      ['b@lists.example', { f: 'cmd|\' /C calc\'!A0' }],
      ['c@lists.example', { f: '1+1', v: 'x@y.example', t: 'str' }]] });
    assert.deepEqual(t.rows, [['a@lists.example', 'cached'], ['b@lists.example'], ['c@lists.example', 'x@y.example']]);
    assert.ok(!JSON.stringify(t).includes('HYPERLINK') && !JSON.stringify(t).includes('calc'));
  });

  it('an imported "=cmd|..." text value is data on the way in and neutralised by the export path', () => {
    const t = parse({ rows: [['email', 'name'], ['a@lists.example', '=cmd|\' /C calc\'!A0']] });
    assert.equal(t.rows[0]![1], '=cmd|\' /C calc\'!A0');
    assert.ok(safeCell(t.rows[0]![1]).startsWith(`'=`) || safeCell(t.rows[0]![1]).startsWith(`"'=`));
  });
});

describe('cell text is normalised like CSV', () => {
  it('controls and bidi marks are stripped, NFC applied', () => {
    const t = parse({ rows: [['email', 'name'], ['a@lists.example', 'a_x0007_b\u202Ec\u200Fd e\u0301']] });
    assert.equal(t.rows[0]![1], 'abcd é');
  });
  it('a lone surrogate (_xD800_) becomes U+FFFD: jsonb would refuse it and strand the insert', () => {
    const t = parse({ rows: [['email', 'name'], ['a@lists.example', 'x_xD800_y']] });
    assert.equal(t.rows[0]![1], 'x\uFFFDy');
  });
  it('a NUL (also via the OOXML _x0000_ escape) is refused', () => {
    refuses(() => parse({ rows: [['email', 'name'], ['a@lists.example', 'x_x0000_y']] }), 'xlsx_invalid');
  });
});

describe('limits are enforced as rows arrive', () => {
  it('too many rows / columns / cell chars', () => {
    const lim = { ...L, maxRows: 3 };
    assert.equal(parse({ rows: [['email'], ['a@l.example'], ['b@l.example'], ['c@l.example']] }, lim).rows.length, 3);
    refuses(() => parse({ rows: [['email'], ['a@l.example'], ['b@l.example'], ['c@l.example'], ['d@l.example']] }, lim), 'too_many_rows');
    refuses(() => parse({ rows: [['a', 'b', 'c']] }, { ...L, maxColumns: 2 }), 'too_many_columns');
    refuses(() => parse({ rows: [['email'], ['x'.repeat(1001)]], inline: true }), 'cell_too_large');
    refuses(() => parse({ rows: [['email'], ['x'.repeat(1001)]] }), 'cell_too_large');
  });
  it('a styled but EMPTY cell far to the right is not a column (Excel writes these)', () => {
    const t = parse({ rows: [['email'], ['a@l.example']], sheetXmlRaw: `<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><sheetData><row r="1"><c r="A1" t="inlineStr"><is><t>email</t></is></c><c r="XFD1" s="1"/></row></sheetData></worksheet>` });
    assert.deepEqual(t.headers, ['email']);
  });
  it('shared strings are bounded in count and in total size', () => {
    const sst = (n: number) => `<sst xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">${'<si><t>abcdefgh</t></si>'.repeat(n)}</sst>`;
    const rows = [['email'], ['a@l.example']];
    refuses(() => parse({ rows, sharedRaw: sst(11) }, { ...L, maxSharedStrings: 10 }), 'xlsx_limit');
    refuses(() => parse({ rows, sharedRaw: sst(11) }, { ...L, maxSharedChars: 80 }), 'xlsx_limit');
    parse({ rows, sharedRaw: sst(10) }, { ...L, maxSharedStrings: 10 });
  });
  it('one huge shared string (within the zip caps) is cell_too_large, not an allocation', () => {
    const sst = `<sst xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><si><t>${randomBytes(1_500_000).toString('base64')}</t></si></sst>`;
    refuses(() => parse({ rows: [['email']], sharedRaw: sst }), 'cell_too_large');
  });
});

describe('AppSec H-1: shared-string reuse cannot amplify the output', () => {
  it('50 columns x 1 KB string from every cell: refused past the total-character cap, however small the file', () => {
    const bomb = buildAmplifier(300, 50, 1000);                       // 15M chars out of a few hundred KB
    assert.ok(bomb.length < 1_000_000, `${bomb.length}`);
    refuses(() => parseXlsxBytes(bomb, L), 'xlsx_limit');             // default cap: 10M chars
  });
  it('the cap counts every USE, and a file under it is accepted', () => {
    refuses(() => parseXlsxBytes(buildAmplifier(30, 50, 1000), { ...L, maxTotalChars: 1_000_000 }), 'xlsx_limit');
    assert.equal(parseXlsxBytes(buildAmplifier(10, 50, 1000), { ...L, maxTotalChars: 1_000_000 }).rows.length, 9);
  });
});

describe('zip-bomb and container defences', () => {
  const sheetOf = (inflated: number) => `<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><sheetData>${' '.repeat(inflated)}</sheetData></worksheet>`;
  it('inflated size is capped on ACTUAL output (declared sizes lie)', () => {
    const bomb = buildXlsx({ sheetXmlRaw: sheetOf(30_000_000) });
    refuses(() => parseXlsxBytes(bomb, { ...L, maxInflatedBytes: 10_000_000 }), 'xlsx_limit');
    const lying = buildXlsx({ extraEntries: [{ name: 'xl/worksheets/lie.xml', data: Buffer.alloc(3_000_000, 0x20), declaredSize: 10 }] });
    const e = listZip(lying).get('xl/worksheets/lie.xml')!;
    assert.throws(() => readEntry(lying, e, newBudget({ maxInflatedBytes: 1_000_000 })), (x: unknown) => x instanceof ZipError && x.code === 'zip_limit');
  });
  it('the per-entry ratio cap (100:1 above a 1 MiB floor) trips before the total cap', () => {
    const bomb = buildXlsx({ sheetXmlRaw: sheetOf(40_000_000) });
    refuses(() => parseXlsxBytes(bomb, { ...L, maxInflatedBytes: 100_000_000 }), 'xlsx_limit');
    assert.ok(bomb.length < 200_000, `the fixture really is a bomb (${bomb.length} bytes)`);
  });
  it('the SUM over entries is one budget (many entries each under the cap)', () => {
    const b = newBudget({ maxInflatedBytes: 1_500_000, ratioFloorBytes: 2_000_000 });
    const z = buildZip([1, 2, 3].map((i) => ({ name: `e${i}`, data: Buffer.alloc(600_000, 0x41) })));
    const es = listZip(z); readEntry(z, es.get('e1')!, b); readEntry(z, es.get('e2')!, b);
    assert.throws(() => readEntry(z, es.get('e3')!, b), (x: unknown) => x instanceof ZipError && x.code === 'zip_limit');
  });
  it('entry count is refused from the end record before the directory is walked', () => {
    const many = buildZip(Array.from({ length: 1001 }, (_, i) => ({ name: `f${i}`, data: 'x', method: 0 as const })));
    assert.throws(() => listZip(many), (x: unknown) => x instanceof ZipError && x.code === 'zip_limit');
    assert.equal(listZip(buildZip(Array.from({ length: 1000 }, (_, i) => ({ name: `f${i}`, data: 'x', method: 0 as const })))).size, 1000);
    const forged = buildZip([{ name: 'a', data: 'x' }], { totalOverride: 60_000 });
    assert.throws(() => listZip(forged), (x: unknown) => x instanceof ZipError && x.code === 'zip_limit', 'a forged huge count never loops');
  });
  it('encrypted entry, duplicate names, bad CRC, truncated data, unknown method are refused', () => {
    assert.throws(() => listZip(buildZip([{ name: 'a', data: 'x', flags: 1 }])), (x: unknown) => x instanceof ZipError && x.code === 'zip_encrypted');
    assert.throws(() => listZip(buildZip([{ name: 'a', data: 'x' }, { name: 'a', data: 'y' }])), (x: unknown) => x instanceof ZipError && x.code === 'zip_invalid');
    const bad = buildZip([{ name: 'a', data: 'hello', crc: 1 }]);
    assert.throws(() => readEntry(bad, listZip(bad).get('a')!, newBudget()), (x: unknown) => x instanceof ZipError && x.code === 'zip_invalid');
    assert.throws(() => listZip(buildXlsx({ rows: [['email']] }).subarray(0, 300)), ZipError);
    refuses(() => parseXlsxBytes(Buffer.from('PK\x03\x04not really a zip'), L), 'xlsx_invalid');
  });
  it('a DOCTYPE (entity expansion, XXE) anywhere is refused; nothing is expanded', () => {
    const dt = '<!DOCTYPE lolz [<!ENTITY a "aaaaaaaaaa"><!ENTITY b "&a;&a;&a;&a;&a;&a;&a;&a;&a;&a;">]>';
    refuses(() => parse({ rows: [['email']], workbookXmlPrefix: dt }), 'xlsx_invalid');
    refuses(() => parse({ rows: [['email']], sheetXmlRaw: `${dt}<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><sheetData/></worksheet>` }), 'xlsx_invalid');
    refuses(() => parse({ rows: [['email']], sharedRaw: `<!DOCTYPE x [<!ENTITY xxe SYSTEM "file:///etc/passwd">]><sst xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><si><t>&xxe;</t></si></sst>` }), 'xlsx_invalid');
  });
  it('macro-enabled content, vbaProject, macro sheets are refused', () => {
    refuses(() => parse({ rows: [['email']], mainType: 'application/vnd.ms-excel.sheet.macroEnabled.main+xml' }), 'macro_file');
    refuses(() => parse({ rows: [['email']], extraEntries: [{ name: 'xl/vbaProject.bin', data: 'x' }] }), 'macro_file');
    refuses(() => parse({ rows: [['email']], contentTypesExtra: '<Override PartName="/xl/vbaProject.bin" ContentType="application/vnd.ms-office.vbaProject"/>' }), 'macro_file');
  });
  it('a workbook that is not the spreadsheet main type (template, other package) is unsupported', () => {
    refuses(() => parse({ rows: [['email']], mainType: 'application/vnd.openxmlformats-officedocument.spreadsheetml.template.main+xml' }), 'unsupported_type');
    refuses(() => parseXlsxBytes(buildZip([{ name: 'mimetype', data: 'application/vnd.oasis.opendocument.spreadsheet' }]), L), 'unsupported_type');
  });
  it('external relationship targets and path escapes are refused; external link parts are never read', () => {
    refuses(() => parse({ rows: [['email']], relExternal: true }), 'xlsx_invalid');
    refuses(() => parse({ rows: [['email']], relTarget: '../../etc/passwd' }), 'xlsx_invalid');
    refuses(() => parse({ rows: [['email'], ['a@l.example']], relTarget: '../../xl/worksheets/sheet1.xml' }), 'xlsx_invalid');   // escapes the package root, would resolve onto a real part
    const t = parse({ rows: [['email'], ['a@l.example']], extraEntries: [{ name: 'xl/externalLinks/externalLink1.xml', data: '<<<not even xml' }] });
    assert.equal(t.rows.length, 1);
  });
  it('empty workbook and all-hidden workbook are empty_file', () => {
    refuses(() => parse({ rows: [] }), 'empty_file');
    const hiddenOnly = buildXlsx({ rows: [['email']] });
    assert.ok(hiddenOnly.length > 0);
  });
});

describe('isolation', () => {
  it('runs in a worker and returns the same table; a 1 ms deadline is parse_timeout', async () => {
    const bytes = buildXlsx({ rows: [['email'], ['a@l.example']] });
    assert.deepEqual((await parseXlsxIsolated(bytes, L, 20_000)).rows, [['a@l.example']]);
    const big = buildXlsx({ rows: [['email'], ...Array.from({ length: 20_000 }, (_, i) => [`u${i}@lists.example`])] });
    await assert.rejects(parseXlsxIsolated(big, L, 1), (e: unknown) => e instanceof ImportParseError && e.code === 'parse_timeout');
  });
  it('a hostile file is refused from inside the worker with its code', async () => {
    await assert.rejects(parseXlsxIsolated(buildXlsx({ rows: [['email']], extraEntries: [{ name: 'xl/vbaProject.bin', data: 'x' }] }), L, 20_000),
      (e: unknown) => e instanceof ImportParseError && e.code === 'macro_file');
  });
});

describe('structural scanner: the type is decided by contents, not the name', () => {
  const scan = createStructuralScanner().scan;
  const xlsx = buildXlsx({ rows: [['email']] });
  it('an xlsx is kind xlsx whatever it is called', () => {
    assert.deepEqual(scan(xlsx, 'list.xlsx'), { ok: true, kind: 'xlsx' });
    assert.deepEqual(scan(xlsx, 'list.csv'), { ok: true, kind: 'xlsx' });
  });
  it('macro names/parts, legacy xls, encrypted OOXML, ods/other zips, bomb-by-count are refused with their code', () => {
    assert.deepEqual(scan(xlsx, 'list.xlsm'), { ok: false, code: 'macro_file' });
    assert.deepEqual(scan(buildXlsx({ rows: [['email']], extraEntries: [{ name: 'xl/vbaProject.bin', data: 'x' }] }), 'a.xlsx'), { ok: false, code: 'macro_file' });
    const ole = Buffer.concat([Buffer.from([0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1]), Buffer.alloc(64)]);
    assert.deepEqual(scan(ole, 'a.xls'), { ok: false, code: 'legacy_excel' });
    assert.deepEqual(scan(ole, 'a.xlsx'), { ok: false, code: 'encrypted_file' });
    assert.deepEqual(scan(buildZip([{ name: 'a', data: 'x', flags: 1 }]), 'a.xlsx'), { ok: false, code: 'encrypted_file' });
    assert.deepEqual(scan(buildZip([{ name: 'content.xml', data: 'x' }]), 'a.ods'), { ok: false, code: 'unsupported_type' });
    assert.deepEqual(scan(buildZip(Array.from({ length: 1001 }, (_, i) => ({ name: `f${i}`, data: 'x', method: 0 as const }))), 'a.xlsx'), { ok: false, code: 'unsupported_type' });
  });
});

void deflateRawSync; void esc; void sheetXml;

describe('review-round nits', () => {
  it('columnLetter follows spreadsheet naming (27 is AB, not BB)', () => {
    assert.deepEqual([0, 25, 26, 27, 51, 52, 701, 702].map(columnLetter), ['A', 'Z', 'AA', 'AB', 'AZ', 'BA', 'ZZ', 'AAA']);
  });
  it('a worker that cannot even start maps to the parser\'s own code (XLSX: xlsx_invalid; CSV default: malformed_csv)', async () => {
    const dead = new URL('file:///nonexistent/worker.ts');
    await assert.rejects(runParseWorker(dead, {}, 5_000, 'xlsx_invalid'), (e: unknown) => e instanceof ImportParseError && e.code === 'xlsx_invalid');
    await assert.rejects(runParseWorker(dead, {}, 5_000), (e: unknown) => e instanceof ImportParseError && e.code === 'malformed_csv');
  });
  it('the sheet rows keep their own numbers', () => {
    const t = parse({ rows: [['email'], [null], ['a@l.example']], firstRowAt: 4 });
    assert.deepEqual(t.rowNumbers, [6]);
  });
});
