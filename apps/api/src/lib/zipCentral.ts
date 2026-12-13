/**
 * lib/zipCentral.ts — a minimal, bounded ZIP reader for untrusted OOXML uploads (FT-2 1b).
 *
 * Why not a library: the only operations needed are "list the central directory" and "inflate a few
 * named entries under a hard output cap". node:zlib's `maxOutputLength` is that cap, enforced on the
 * ACTUAL inflated bytes (declared sizes are attacker-controlled and are only cross-checked). Nothing
 * is ever extracted to disk and no entry is inflated unless the caller asks for it by name.
 *
 * Refused outright: ZIP64, multi-disk, encrypted entries, methods other than stored/deflate,
 * duplicate entry names (two readers could disagree about which one wins), entry counts above the
 * cap (checked from the end-of-central-directory record BEFORE the directory is walked), data that
 * runs outside the file, and a CRC or size that differs from the directory.
 */
import { crc32, inflateRawSync } from 'node:zlib';

export type ZipErrorCode = 'zip_invalid' | 'zip_limit' | 'zip_encrypted';
export class ZipError extends Error {
  readonly code: ZipErrorCode;
  constructor(code: ZipErrorCode) { super(code); this.code = code; }
}

export type ZipEntry = { name: string; method: number; compressedSize: number; size: number; crc: number; localOffset: number };

export const ZIP_DEFAULTS = { maxEntries: 1_000, maxInflatedBytes: 100 * 1024 * 1024, maxRatio: 100, ratioFloorBytes: 1024 * 1024 } as const;

const EOCD_SIG = 0x06054b50; const CEN_SIG = 0x02014b50; const LOC_SIG = 0x04034b50;

export function listZip(buf: Buffer, maxEntries: number = ZIP_DEFAULTS.maxEntries): Map<string, ZipEntry> {
  if (buf.length < 22) throw new ZipError('zip_invalid');
  let eocd = -1;
  for (let i = buf.length - 22; i >= Math.max(0, buf.length - 22 - 0xffff); i--) {
    if (buf.readUInt32LE(i) === EOCD_SIG) { eocd = i; break; }
  }
  if (eocd < 0) throw new ZipError('zip_invalid');
  const disk = buf.readUInt16LE(eocd + 4); const cdDisk = buf.readUInt16LE(eocd + 6);
  const total = buf.readUInt16LE(eocd + 10); const cdSize = buf.readUInt32LE(eocd + 12); const cdOffset = buf.readUInt32LE(eocd + 16);
  if (disk !== 0 || cdDisk !== 0 || total === 0xffff || cdSize === 0xffffffff || cdOffset === 0xffffffff) throw new ZipError('zip_invalid');
  if (total > maxEntries) throw new ZipError('zip_limit');                    // before walking the directory
  if (cdOffset + cdSize > eocd) throw new ZipError('zip_invalid');
  const out = new Map<string, ZipEntry>();
  let p = cdOffset;
  for (let n = 0; n < total; n++) {
    if (p + 46 > buf.length || buf.readUInt32LE(p) !== CEN_SIG) throw new ZipError('zip_invalid');
    const flags = buf.readUInt16LE(p + 8); const method = buf.readUInt16LE(p + 10);
    const nameLen = buf.readUInt16LE(p + 28); const extraLen = buf.readUInt16LE(p + 30); const commentLen = buf.readUInt16LE(p + 32);
    if (p + 46 + nameLen > buf.length) throw new ZipError('zip_invalid');
    const name = buf.toString('utf8', p + 46, p + 46 + nameLen);
    if (flags & 1) throw new ZipError('zip_encrypted');
    if (name.includes('\0') || out.has(name)) throw new ZipError('zip_invalid');
    out.set(name, { name, method, crc: buf.readUInt32LE(p + 16), compressedSize: buf.readUInt32LE(p + 20), size: buf.readUInt32LE(p + 24), localOffset: buf.readUInt32LE(p + 42) });
    p += 46 + nameLen + extraLen + commentLen;
  }
  if (out.size !== total) throw new ZipError('zip_invalid');
  return out;
}

/** One budget per archive: every inflate draws from it, so the SUM of what we ever inflate is capped. */
export type InflateBudget = { remaining: number; maxRatio: number; ratioFloorBytes: number };
export const newBudget = (o: Partial<{ maxInflatedBytes: number; maxRatio: number; ratioFloorBytes: number }> = {}): InflateBudget => ({
  remaining: o.maxInflatedBytes ?? ZIP_DEFAULTS.maxInflatedBytes, maxRatio: o.maxRatio ?? ZIP_DEFAULTS.maxRatio, ratioFloorBytes: o.ratioFloorBytes ?? ZIP_DEFAULTS.ratioFloorBytes,
});

export function readEntry(buf: Buffer, e: ZipEntry, budget: InflateBudget): Buffer {
  const lo = e.localOffset;
  if (lo + 30 > buf.length || buf.readUInt32LE(lo) !== LOC_SIG) throw new ZipError('zip_invalid');
  const start = lo + 30 + buf.readUInt16LE(lo + 26) + buf.readUInt16LE(lo + 28);
  const end = start + e.compressedSize;
  if (end > buf.length) throw new ZipError('zip_invalid');
  const raw = buf.subarray(start, end);
  // The cap is on real output: the ratio allowance (with a floor for tiny entries) and what is left of the archive budget.
  const cap = Math.min(budget.remaining, Math.max(budget.ratioFloorBytes, e.compressedSize * budget.maxRatio));
  let data: Buffer;
  if (e.method === 0) {
    if (e.compressedSize > cap) throw new ZipError('zip_limit');
    data = Buffer.from(raw);
  } else if (e.method === 8) {
    try { data = inflateRawSync(raw, { maxOutputLength: Math.max(1, cap) }); }
    catch (err) { throw new ZipError((err as { code?: string }).code === 'ERR_BUFFER_TOO_LARGE' ? 'zip_limit' : 'zip_invalid'); }
  } else throw new ZipError('zip_invalid');
  if (data.length !== e.size || crc32(data) !== e.crc) throw new ZipError('zip_invalid');
  budget.remaining -= data.length;
  return data;
}
