/**
 * test/helpers/xlsx.ts — build ZIP and XLSX fixtures by hand, so an adversarial file can break any rule
 * (lying sizes, a DOCTYPE, a bomb, a formula with a payload) without a spreadsheet library to stop us.
 */
import { crc32, deflateRawSync } from 'node:zlib';

export type ZipFile = { name: string; data: Buffer | string; method?: 0 | 8; flags?: number; declaredSize?: number; crc?: number };

export function buildZip(files: ZipFile[], opts: { totalOverride?: number } = {}): Buffer {
  const parts: Buffer[] = []; const central: Buffer[] = []; let offset = 0;
  for (const f of files) {
    const data = Buffer.isBuffer(f.data) ? f.data : Buffer.from(f.data, 'utf8');
    const method = f.method ?? 8; const comp = method === 8 ? deflateRawSync(data, { level: 9 }) : data;
    const name = Buffer.from(f.name, 'utf8'); const flags = f.flags ?? 0;
    const size = f.declaredSize ?? data.length; const crc = f.crc ?? crc32(data);
    const loc = Buffer.alloc(30); loc.writeUInt32LE(0x04034b50, 0); loc.writeUInt16LE(20, 4); loc.writeUInt16LE(flags, 6); loc.writeUInt16LE(method, 8);
    loc.writeUInt32LE(crc, 14); loc.writeUInt32LE(comp.length, 18); loc.writeUInt32LE(size, 22); loc.writeUInt16LE(name.length, 26);
    const cen = Buffer.alloc(46); cen.writeUInt32LE(0x02014b50, 0); cen.writeUInt16LE(20, 4); cen.writeUInt16LE(20, 6); cen.writeUInt16LE(flags, 8); cen.writeUInt16LE(method, 10);
    cen.writeUInt32LE(crc, 16); cen.writeUInt32LE(comp.length, 20); cen.writeUInt32LE(size, 24); cen.writeUInt16LE(name.length, 28); cen.writeUInt32LE(offset, 42);
    parts.push(loc, name, comp); central.push(cen, name); offset += 30 + name.length + comp.length;
  }
  const cd = Buffer.concat(central);
  const end = Buffer.alloc(22); end.writeUInt32LE(0x06054b50, 0);
  const total = opts.totalOverride ?? files.length;
  end.writeUInt16LE(total, 8); end.writeUInt16LE(total, 10); end.writeUInt32LE(cd.length, 12); end.writeUInt32LE(offset, 16);
  return Buffer.concat([...parts, cd, end]);
}

const NS = 'xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"';
const REL_NS = 'xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"';
const XML = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n';
export const esc = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');

export type Cell = string | number | boolean | null | { f: string; v?: string | number; t?: string } | { raw: string };
export type XlsxOpts = {
  rows?: Cell[][];                       // sheet 1, row i at r = i+1 (null/'' cells omitted)
  firstRowAt?: number;                   // leading empty rows
  inline?: boolean;                      // strings as inlineStr instead of sharedStrings
  hiddenFirst?: Cell[][];                // a hidden first sheet in front of `rows`
  secondSheet?: Cell[][];
  merge?: string[];
  mainType?: string;                     // workbook content type override
  extraEntries?: ZipFile[];
  contentTypesExtra?: string;
  workbookXmlPrefix?: string;            // e.g. a DOCTYPE
  sharedRaw?: string;                    // replace sharedStrings.xml entirely
  sheetXmlRaw?: string;                  // replace sheet1 xml entirely
  relTarget?: string; relExternal?: boolean;
};

export function colName(i: number): string { let s = ''; for (let n = i + 1; n > 0; n = Math.floor((n - 1) / 26)) s = String.fromCharCode(65 + ((n - 1) % 26)) + s; return s; }

export function sheetXml(rows: Cell[][], shared: string[] | null, firstRowAt = 1, merge: string[] = []): string {
  const idx = (s: string) => { if (!shared) return -1; let i = shared.indexOf(s); if (i < 0) { shared.push(s); i = shared.length - 1; } return i; };
  const out = rows.map((cells, ri) => {
    const r = firstRowAt + ri;
    const cs = cells.map((c, ci) => {
      const ref = `${colName(ci)}${r}`;
      if (c === null || c === '') return '';
      if (typeof c === 'number') return `<c r="${ref}"><v>${c}</v></c>`;
      if (typeof c === 'boolean') return `<c r="${ref}" t="b"><v>${c ? 1 : 0}</v></c>`;
      if (typeof c === 'string') return shared ? `<c r="${ref}" t="s"><v>${idx(c)}</v></c>` : `<c r="${ref}" t="inlineStr"><is><t xml:space="preserve">${esc(c)}</t></is></c>`;
      if ('raw' in c) return c.raw;
      return `<c r="${ref}"${c.t ? ` t="${c.t}"` : ''}><f>${esc(c.f)}</f>${c.v === undefined ? '' : `<v>${esc(String(c.v))}</v>`}</c>`;
    }).join('');
    return `<row r="${r}">${cs}</row>`;
  }).join('');
  const m = merge.length ? `<mergeCells count="${merge.length}">${merge.map((x) => `<mergeCell ref="${x}"/>`).join('')}</mergeCells>` : '';
  return `${XML}<worksheet ${NS}><sheetData>${out}</sheetData>${m}</worksheet>`;
}

export function buildXlsx(o: XlsxOpts = {}): Buffer {
  const shared: string[] | null = o.inline ? null : [];
  const s1 = o.sheetXmlRaw ?? sheetXml(o.rows ?? [], shared, (o.firstRowAt ?? 1), o.merge);
  const s0 = o.hiddenFirst ? sheetXml(o.hiddenFirst, shared) : null;
  const s2 = o.secondSheet ? sheetXml(o.secondSheet, shared) : null;
  const sheets: string[] = []; const rels: string[] = []; const files: ZipFile[] = []; let n = 0;
  const add = (xml: string, hidden = false, target?: string) => {
    n++; sheets.push(`<sheet name="S${n}" sheetId="${n}"${hidden ? ' state="hidden"' : ''} r:id="rId${n}"/>`);
    rels.push(`<Relationship Id="rId${n}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="${target ?? `worksheets/sheet${n}.xml`}"${o.relExternal && n === 1 ? ' TargetMode="External"' : ''}/>`);
    files.push({ name: `xl/worksheets/sheet${n}.xml`, data: xml });
  };
  if (s0) add(s0, true);
  add(s1, false, !s0 ? o.relTarget : undefined);
  if (s2) add(s2);
  rels.push(`<Relationship Id="rIdS" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/sharedStrings" Target="sharedStrings.xml"/>`);
  const sst = o.sharedRaw ?? `${XML}<sst ${NS}>${(shared ?? []).map((s) => `<si><t xml:space="preserve">${esc(s)}</t></si>`).join('')}</sst>`;
  return buildZip([
    { name: '[Content_Types].xml', data: `${XML}<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Override PartName="/xl/workbook.xml" ContentType="${o.mainType ?? 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml'}"/>${o.contentTypesExtra ?? ''}</Types>` },
    { name: 'xl/workbook.xml', data: `${XML}${o.workbookXmlPrefix ?? ''}<workbook ${NS} ${REL_NS}><sheets>${sheets.join('')}</sheets></workbook>` },
    { name: 'xl/_rels/workbook.xml.rels', data: `${XML}<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">${rels.join('')}</Relationships>` },
    { name: 'xl/sharedStrings.xml', data: sst },
    ...files, ...(o.extraEntries ?? []),
  ]);
}

/**
 * AppSec H-1 reproducer: every cell of a `rows` x `cols` sheet points at ONE shared string of `chars` characters, so the
 * file is tiny while the parsed table is rows * cols * chars characters. (The varying `s` attribute defeats compression
 * of the repeated cell XML, as in the original reproducer.)
 */
export function buildAmplifier(rows: number, cols: number, chars: number): Buffer {
  const parts: string[] = []; let s = 3;
  for (let r = 1; r <= rows; r++) {
    parts.push(`<row r="${r}">`);
    for (let c = 0; c < cols; c++) { s = (s * 1103515245 + 12345) & 0x7fffffff; parts.push(`<c t="s" s="${s}"><v>0</v></c>`); }
    parts.push('</row>');
  }
  return buildXlsx({
    sheetXmlRaw: `${XML}<worksheet ${NS}><sheetData>${parts.join('')}</sheetData></worksheet>`,
    sharedRaw: `${XML}<sst ${NS}><si><t>${'x'.repeat(chars)}</t></si></sst>`,
  });
}
