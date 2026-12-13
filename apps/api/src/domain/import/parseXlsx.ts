/**
 * domain/import/parseXlsx.ts — a minimal, hardened XLSX reader (FT-2 Phase 1b, doc 20 §2.3).
 *
 * Reads ONLY: [Content_Types].xml, xl/workbook.xml (+ its rels), xl/sharedStrings.xml and the first
 * visible worksheet. Never read, never followed: styles, drawings, external links, custom XML,
 * anything else in the package. Formulas are NEVER evaluated: a cell's cached <v> is its value, and
 * a formula with no cached value is empty. Refused: macro-enabled packages, encrypted entries,
 * ZIP64, a DOCTYPE anywhere (XXE and entity-expansion attacks have nothing to work with), external
 * relationship targets, and archives over the zip limits (`lib/zipCentral.ts`).
 * Cell text goes through `normaliseText`, the same rule as CSV (NUL refused, controls and bidi
 * stripped, NFC), after the OOXML `_xHHHH_` escapes are decoded (so `_x0000_` is a NUL and is refused).
 * Dates stay what the file stores: serial numbers (styles are not read). Merged cells keep only the
 * value Excel stores, in the top-left cell. Limits are enforced as rows arrive, not after.
 *
 * Library choice: `saxes` 6.0.0 (pinned; SAX, no dependencies beyond `xmlchars`, no DOM, does not
 * resolve entities) over a ~100-line owned ZIP reader on node:zlib, instead of SheetJS CE (fixed
 * builds only from the vendor CDN, off the lockfile/audit trail) or ExcelJS (large tree, loads the
 * whole workbook). Cost: we own the reader, so it is isolated in a worker and AppSec-gated.
 */
import { StringDecoder } from 'node:string_decoder';
import { SaxesParser, type SaxesTagPlain } from 'saxes';
import { listZip, newBudget, readEntry, ZIP_DEFAULTS, ZipError, type InflateBudget, type ZipEntry } from '../../lib/zipCentral.ts';
import { NulInTextError, normaliseText } from './decode.ts';
import { ImportParseError, tableFromRecords, type ParsedTable, type ParseLimits } from './parseTypes.ts';
import { runParseWorker } from './parseIsolated.ts';

export type XlsxLimits = ParseLimits & Partial<{ maxEntries: number; maxInflatedBytes: number; maxRatio: number; ratioFloorBytes: number; maxSharedStrings: number; maxSharedChars: number }> & { maxTotalChars: number };

const MAIN_CT = 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml';
const REL_WORKSHEET = /\/worksheet$/; const REL_SST = /\/sharedStrings$/;
const MAX_SHARED_STRINGS = 1_000_000; const MAX_SHARED_CHARS = 50_000_000;

function zipFail(err: unknown): never {
  if (err instanceof ZipError) throw new ImportParseError(err.code === 'zip_limit' ? 'xlsx_limit' : err.code === 'zip_encrypted' ? 'encrypted_file' : 'xlsx_invalid');
  throw err;
}

/** Stream-parse XML text; `handlers` see tags/text; a DOCTYPE or any XML error is `xlsx_invalid`. */
function sax(xml: Buffer, h: { open?: (t: SaxesTagPlain) => void; close?: (t: SaxesTagPlain) => void; text?: (s: string) => void }): void {
  const p = new SaxesParser({ xmlns: false });
  p.on('doctype', () => { throw new ImportParseError('xlsx_invalid'); });
  p.on('error', () => { throw new ImportParseError('xlsx_invalid'); });
  if (h.open) p.on('opentag', h.open as (t: SaxesTagPlain) => void);
  if (h.close) p.on('closetag', h.close as (t: SaxesTagPlain) => void);
  if (h.text) p.on('text', h.text);
  const dec = new StringDecoder('utf8');
  let first = true;
  for (let i = 0; i < xml.length; i += 65_536) {
    let chunk = dec.write(xml.subarray(i, i + 65_536));
    if (first) { chunk = chunk.replace(/^﻿/, ''); first = false; }
    p.write(chunk);
  }
  p.write(dec.end()); p.close();
}

const attr = (t: SaxesTagPlain, k: string): string | undefined => {
  const v = (t.attributes as Record<string, string>)[k]; return typeof v === 'string' ? v : undefined;
};
const unescapeX = (s: string): string => s.replace(/_x([0-9A-Fa-f]{4})_/g, (_m, h: string) => String.fromCharCode(parseInt(h, 16)));

/** "C5" -> 2 (zero-based column). */
function colOf(ref: string): number | null {
  const m = /^([A-Za-z]{1,3})\d*$/.exec(ref); if (!m) return null;
  let n = 0; for (const ch of m[1]!.toUpperCase()) n = n * 26 + (ch.charCodeAt(0) - 64);
  return n - 1;
}

function resolveTarget(target: string): string | null {
  const parts: string[] = [];
  for (const seg of (target.startsWith('/') ? target.slice(1) : `xl/${target}`).split('/')) {
    if (seg === '..') { if (parts.pop() === undefined) return null; } else if (seg !== '.' && seg !== '') parts.push(seg);
  }
  return parts.join('/');
}

function readSharedStrings(xml: Buffer, limits: XlsxLimits): string[] {
  const out: string[] = []; let chars = 0; let inSi = false; let inT = false; let inPh = 0; let cur = '';
  const maxN = limits.maxSharedStrings ?? MAX_SHARED_STRINGS; const maxChars = limits.maxSharedChars ?? MAX_SHARED_CHARS;
  sax(xml, {
    open: (t) => { if (t.name === 'si') { inSi = true; cur = ''; } else if (t.name === 'rPh') inPh++; else if (t.name === 't' && inSi && inPh === 0) inT = true; },
    text: (s) => {
      if (!inT) return;
      cur += s;
      if (cur.length > limits.maxCellChars) throw new ImportParseError('cell_too_large');
    },
    close: (t) => {
      if (t.name === 't') inT = false;
      else if (t.name === 'rPh') inPh--;
      else if (t.name === 'si') {
        inSi = false; chars += cur.length;
        if (out.length >= maxN || chars > maxChars) throw new ImportParseError('xlsx_limit');
        out.push(normaliseText(unescapeX(cur)));
      }
    },
  });
  return out;
}

export function parseXlsxBytes(bytes: Buffer, limits: XlsxLimits): ParsedTable {
  try { return parseInner(bytes, limits); }
  catch (err) {
    if (err instanceof NulInTextError) throw new ImportParseError('xlsx_invalid');
    return zipFail(err);
  }
}

function parseInner(bytes: Buffer, limits: XlsxLimits): ParsedTable {
  const entries = listZip(bytes, limits.maxEntries ?? ZIP_DEFAULTS.maxEntries);
  const budget: InflateBudget = newBudget(limits);
  const read = (name: string): Buffer | null => { const e: ZipEntry | undefined = entries.get(name); return e ? readEntry(bytes, e, budget) : null; };

  for (const name of entries.keys()) {
    if (/^xl\/(vbaProject\.bin|macrosheets\/|activeX\/)/i.test(name)) throw new ImportParseError('macro_file');
  }
  const ct = read('[Content_Types].xml');
  if (!ct || !entries.has('xl/workbook.xml')) throw new ImportParseError('unsupported_type');   // not an XLSX (ODS, DOCX, plain zip)
  let workbookType: string | null = null;
  sax(ct, { open: (t) => {
    const type = attr(t, 'ContentType') ?? '';
    if (/macroEnabled|vbaProject/i.test(type)) throw new ImportParseError('macro_file');
    if (t.name === 'Override' && attr(t, 'PartName') === '/xl/workbook.xml') workbookType = type;
  } });
  if (workbookType !== MAIN_CT) throw new ImportParseError('unsupported_type');

  const wb = read('xl/workbook.xml')!;
  const sheets: { rid: string | undefined; hidden: boolean }[] = [];
  sax(wb, { open: (t) => {
    if (t.name !== 'sheet') return;
    const rid = Object.entries(t.attributes as Record<string, string>).find(([k]) => k.endsWith(':id'))?.[1];
    sheets.push({ rid, hidden: /^(hidden|veryHidden)$/i.test(attr(t, 'state') ?? '') });
  } });
  const first = sheets.find((s) => !s.hidden);                               // FIRST visible sheet only
  if (!first || !first.rid) throw new ImportParseError('empty_file');

  const rels = new Map<string, { target: string; type: string; external: boolean }>();
  const relsXml = read('xl/_rels/workbook.xml.rels');
  if (!relsXml) throw new ImportParseError('xlsx_invalid');
  sax(relsXml, { open: (t) => {
    if (t.name === 'Relationship') rels.set(attr(t, 'Id') ?? '', { target: attr(t, 'Target') ?? '', type: attr(t, 'Type') ?? '', external: /^external$/i.test(attr(t, 'TargetMode') ?? '') });
  } });
  const rel = rels.get(first.rid);
  if (!rel || rel.external || !REL_WORKSHEET.test(rel.type)) throw new ImportParseError('xlsx_invalid');
  const sheetPath = resolveTarget(rel.target);
  if (!sheetPath || !entries.has(sheetPath)) throw new ImportParseError('xlsx_invalid');
  let shared: string[] = [];
  for (const r of rels.values()) {
    if (!REL_SST.test(r.type) || r.external) continue;
    const p = resolveTarget(r.target); const buf = p && entries.has(p) ? read(p) : null;
    if (buf) shared = readSharedStrings(buf, limits);
    break;
  }

  const records = readSheet(read(sheetPath)!, shared, limits);
  const table = tableFromRecords(records.map((r) => r.cells), records.map((r) => r.no), limits, null);
  return { ...table, sheetCount: sheets.length };
}

function readSheet(xml: Buffer, shared: readonly string[], limits: XlsxLimits): Array<{ no: number; cells: string[] }> {
  const records: Array<{ no: number; cells: string[] }> = []; let rowNo = 0;
  let row: string[] = []; let nextCol = 0; let total = 0;
  const maxTotal = limits.maxTotalChars;                        // one source: config IMPORT_MAX_TOTAL_CHARS
  let col = 0; let type = 'n'; let v = ''; let inline = ''; let inV = false; let inIs = false; let inT = false; let inPh = 0;
  const guard = (s: string) => { if (s.length > limits.maxCellChars) throw new ImportParseError('cell_too_large'); };
  sax(xml, {
    open: (t) => {
      switch (t.name) {
        case 'row': { row = []; nextCol = 0; const r = Number(attr(t, 'r')); rowNo = Number.isInteger(r) && r > rowNo ? r : rowNo + 1; break; }
        case 'c': {
          const ref = attr(t, 'r'); col = (ref ? colOf(ref) : null) ?? nextCol; nextCol = col + 1;
          type = attr(t, 't') ?? 'n'; v = ''; inline = ''; break;
        }
        case 'v': inV = true; break;
        case 'is': inIs = true; break;
        case 'rPh': inPh++; break;
        case 't': if (inIs && inPh === 0) inT = true; break;
        default: break;                                                      // <f> is ignored: formulas are never read, let alone evaluated
      }
    },
    text: (s) => {
      if (inV) { v += s; guard(v); } else if (inT) { inline += s; guard(inline); }
    },
    close: (t) => {
      switch (t.name) {
        case 'v': inV = false; break;
        case 't': inT = false; break;
        case 'is': inIs = false; break;
        case 'rPh': inPh--; break;
        case 'c': {
          let value: string;
          if (type === 's') value = shared[Number.isInteger(Number(v)) && v.trim() !== '' ? Number(v) : -1] ?? '';
          else if (type === 'inlineStr') value = inline;
          else if (type === 'b') value = v.trim() === '1' ? 'TRUE' : 'FALSE';
          else if (type === 'e') value = '';                                // #REF! and friends carry no contact data
          else value = v;
          value = normaliseText(unescapeX(value));
          if (value !== '') {
            // Every USE of a shared string counts: one 1 KB string referenced from a million cells is a gigabyte (AppSec H-1).
            total += value.length;
            if (total > maxTotal) throw new ImportParseError('xlsx_limit');
            if (col >= limits.maxColumns) throw new ImportParseError('too_many_columns');
            while (row.length < col) row.push('');
            row[col] = value;
          }
          break;
        }
        case 'row':
          if (row.some((c) => c.trim() !== '')) {
            records.push({ no: rowNo, cells: row });
            if (records.length - 1 > limits.maxRows) throw new ImportParseError('too_many_rows');
          }
          break;
        default: break;
      }
    },
  });
  return records;
}

/** Run `parseXlsxBytes` in a worker thread: memory-capped, killed at the deadline. */
export function parseXlsxIsolated(bytes: Buffer, limits: XlsxLimits, timeoutMs: number): Promise<ParsedTable> {
  return runParseWorker(new URL('./parseXlsx.worker.ts', import.meta.url), { bytes, limits }, timeoutMs, 'xlsx_invalid');
}
