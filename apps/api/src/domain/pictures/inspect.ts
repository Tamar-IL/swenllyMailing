/**
 * apps/api/src/domain/pictures/inspect.ts — what the server accepts as a picture, decided from the bytes alone.
 *
 * The file name and the declared content type are never read: a picture is a JPEG or a PNG because its structure says so.
 * `cleanPicture` REBUILDS the file from the parts a picture needs, so everything else is gone by construction: EXIF
 * (with the place the photo was taken), XMP, comments, embedded thumbnails, animation, and anything appended after the
 * end marker. SVG, GIF and the rest are refused: they are documents, or they move. No decoder, no dependency.
 *
 * A PNG's pixels are unpacked once, off the event loop, to prove that they are exactly the pixels the file declares.
 */
import { crc32, inflate } from 'node:zlib';

export const PICTURE_LIMITS = {
  /** One picture. The browser re-encodes to fit well below it. */
  bytes: 250_000,
  /** All pictures of one message together, the logo included. */
  messageBytes: 600_000,
  minSide: 16, maxSide: 2400, maxPixels: 2_000_000,   // the browser sends at most 1200 x 1600
  /** Rows in one account's library. */
  perTenant: 500,
  /** Bytes one account keeps, pictures out of the library that some message still carries included. */
  accountBytes: 150_000_000,
} as const;

export type PictureProblem = 'picture_type' | 'picture_damaged' | 'picture_too_large' | 'picture_dimensions';
export type CleanPicture = { bytes: Buffer; contentType: 'image/jpeg' | 'image/png'; width: number; height: number };
export type CleanResult = { ok: true; picture: CleanPicture } | { ok: false; problem: PictureProblem };

class Refuse extends Error {
  readonly problem: PictureProblem;
  constructor(problem: PictureProblem) { super(problem); this.problem = problem; }
}

const PNG_SIGNATURE = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);

export async function cleanPicture(input: Buffer, maxBytes: number = PICTURE_LIMITS.bytes): Promise<CleanResult> {
  try {
    const kind = input.subarray(0, 8).equals(PNG_SIGNATURE) ? 'png' : input[0] === 0xff && input[1] === 0xd8 && input[2] === 0xff ? 'jpeg' : null;
    if (kind === null) return { ok: false, problem: 'picture_type' };
    const out = kind === 'png' ? await cleanPng(input, maxBytes) : cleanJpeg(input);
    if (out.bytes.length > maxBytes) return { ok: false, problem: 'picture_too_large' };
    return { ok: true, picture: { ...out, contentType: kind === 'png' ? 'image/png' : 'image/jpeg' } };
  } catch (err) {
    if (err instanceof Refuse) return { ok: false, problem: err.problem };
    if (err instanceof RangeError) return { ok: false, problem: 'picture_damaged' };   // a length that points past the end
    throw err;
  }
}

function checkSize(width: number, height: number): void {
  const L = PICTURE_LIMITS;
  if (width < L.minSide || height < L.minSide || width > L.maxSide || height > L.maxSide || width * height > L.maxPixels) throw new Refuse('picture_dimensions');
}

// ---- JPEG --------------------------------------------------------------------------------------

/** Kept: tables, frame, scans, restart interval, and the two segments a decoder needs to read colours right (JFIF, Adobe). */
const JPEG_KEEP = new Set([0xdb, 0xc4, 0xdd, 0xda, 0xe0, 0xee]);
const FRAMES = new Set([0xc0, 0xc1, 0xc2]);   // baseline, extended, progressive: what mail clients decode

function cleanJpeg(b: Buffer): { bytes: Buffer; width: number; height: number } {
  const parts: Buffer[] = [b.subarray(0, 2)];
  let at = 2, size: { width: number; height: number } | null = null, scans = 0;
  for (;;) {
    if (b[at] !== 0xff) throw new Refuse('picture_damaged');
    while (b[at] === 0xff) at++;                       // fill bytes before a marker are allowed
    const marker = b[at++];
    if (marker === undefined) throw new Refuse('picture_damaged');
    if (marker === 0xd9) break;                         // end of image: whatever follows is not part of the picture
    if (marker === 0x00 || (marker >= 0xd0 && marker <= 0xd8)) throw new Refuse('picture_damaged');
    const length = b.readUInt16BE(at);
    const body = b.subarray(at, at + length);
    if (length < 2 || body.length !== length) throw new Refuse('picture_damaged');
    at += length;
    if (marker >= 0xc0 && marker <= 0xcf && marker !== 0xc4 && marker !== 0xc8 && marker !== 0xcc) {
      if (!FRAMES.has(marker) || size !== null || length < 8) throw new Refuse('picture_damaged');
      size = { height: body.readUInt16BE(3), width: body.readUInt16BE(5) };
      if (![1, 3].includes(body[7]!)) throw new Refuse('picture_type');   // four-colour print files show in wrong colours
      checkSize(size.width, size.height);
      parts.push(Buffer.from([0xff, marker]), body);
    } else if (JPEG_KEEP.has(marker)) {
      // A JFIF segment may carry a thumbnail of the original picture: only its fixed part is kept, with the thumbnail size at zero.
      if (marker === 0xe0) {
        if (body.toString('latin1', 2, 7) !== 'JFIF\0' || length < 16) continue;
        const jfif = Buffer.from(body.subarray(0, 16));
        jfif.writeUInt16BE(16, 0); jfif[14] = 0; jfif[15] = 0;
        parts.push(Buffer.from([0xff, marker]), jfif);
      } else if (marker === 0xee) {
        if (body.toString('latin1', 2, 7) !== 'Adobe' || length !== 14) continue;
        parts.push(Buffer.from([0xff, marker]), body);
      } else parts.push(Buffer.from([0xff, marker]), body);
    }
    if (marker === 0xda) {
      if (size === null) throw new Refuse('picture_damaged');
      scans++;
      const from = at;
      // Entropy-coded data runs to the next real marker: `FF 00` is an escaped byte, `FF D0..D7` a restart.
      while (at < b.length && !(b[at] === 0xff && b[at + 1] !== 0x00 && b[at + 1] !== 0xff && !(b[at + 1]! >= 0xd0 && b[at + 1]! <= 0xd7))) at++;
      if (at >= b.length) throw new Refuse('picture_damaged');
      parts.push(b.subarray(from, at));
    }
  }
  if (size === null || scans === 0) throw new Refuse('picture_damaged');
  return { bytes: Buffer.concat([...parts, Buffer.from([0xff, 0xd9])]), ...size };
}

// ---- PNG ---------------------------------------------------------------------------------------

const CHANNELS: Record<number, number> = { 0: 1, 2: 3, 3: 1, 4: 2, 6: 4 };
/** The parts kept, and the only lengths each may have: a part that says more than the format needs is not kept as it is. */
const PNG_KEEP: Record<string, (length: number) => boolean> = {
  IHDR: (n) => n === 13, PLTE: (n) => n > 0 && n <= 768 && n % 3 === 0, tRNS: (n) => n > 0 && n <= 256,
  gAMA: (n) => n === 4, sRGB: (n) => n === 1, IDAT: () => true, IEND: (n) => n === 0,
};
/** Interlaced files hold seven smaller pictures: first column and row of each, and the steps between. */
const PASSES = [[0, 0, 8, 8], [4, 0, 8, 8], [0, 4, 4, 8], [2, 0, 4, 4], [0, 2, 2, 4], [1, 0, 2, 2], [0, 1, 1, 2]] as const;

/** Every row is one filter byte and its pixels, rounded up to whole bytes. */
function unpackedLength(width: number, height: number, bitsPerPixel: number, interlaced: boolean): number {
  const rows = (w: number, h: number): number => (w <= 0 || h <= 0 ? 0 : (Math.ceil((w * bitsPerPixel) / 8) + 1) * h);
  return interlaced ? PASSES.reduce((n, [x, y, dx, dy]) => n + rows(Math.ceil((width - x) / dx), Math.ceil((height - y) / dy)), 0) : rows(width, height);
}

/** Exactly `expected` bytes, from all of the input. Bounded, so a small file cannot unpack into a large one; in zlib's own thread. */
const unpacksTo = (packed: Buffer, expected: number): Promise<boolean> => new Promise((done) => {
  inflate(packed, { maxOutputLength: expected, chunkSize: 256 * 1024, info: true }, (err, result) => {
    if (err) { done(false); return; }
    const { buffer, engine } = result as unknown as { buffer: Buffer; engine: { bytesWritten: number } };
    done(buffer.length === expected && engine.bytesWritten === packed.length);
  });
});

async function cleanPng(b: Buffer, maxBytes: number): Promise<{ bytes: Buffer; width: number; height: number }> {
  const parts: Buffer[] = [PNG_SIGNATURE], pixels: Buffer[] = [], once = new Set<string>();
  let at = 8, size: { width: number; height: number } | null = null, expected = 0, kept = 0;
  for (;;) {
    const length = b.readUInt32BE(at);
    const chunk = b.subarray(at, at + 12 + length);
    if (chunk.length !== 12 + length) throw new Refuse('picture_damaged');
    const type = chunk.toString('latin1', 4, 8);
    if (crc32(chunk.subarray(4, 8 + length)) !== chunk.readUInt32BE(8 + length)) throw new Refuse('picture_damaged');
    if ((size === null) !== (type === 'IHDR')) throw new Refuse('picture_damaged');   // first, and once
    const fits = PNG_KEEP[type];
    if (fits) {
      if (!fits(length) || (type !== 'IDAT' && once.has(type))) throw new Refuse('picture_damaged');
      once.add(type); parts.push(chunk);
      if ((kept += chunk.length) > maxBytes) throw new Refuse('picture_too_large');   // before anything is unpacked
    } else if (type[0] === type[0]!.toUpperCase()) throw new Refuse('picture_damaged');  // an unknown chunk the format says cannot be skipped
    if (type === 'IHDR') {
      size = { width: chunk.readUInt32BE(8), height: chunk.readUInt32BE(12) };
      checkSize(size.width, size.height);
      const depth = chunk[16]!, colour = chunk[17]!, channels = CHANNELS[colour], interlace = chunk[20]!;
      if (depth === 16) throw new Refuse('picture_type');   // twice the bytes for colours no mail shows; browsers never write it
      if (channels === undefined || ![1, 2, 4, 8].includes(depth) || (depth < 8 && channels > 1) || chunk[18] !== 0 || chunk[19] !== 0 || interlace > 1) throw new Refuse('picture_damaged');
      expected = unpackedLength(size.width, size.height, channels * depth, interlace === 1);
    }
    if (type === 'IDAT') pixels.push(chunk.subarray(8, 8 + length));
    at += 12 + length;
    if (type === 'IEND') break;
  }
  if (pixels.length === 0 || !(await unpacksTo(Buffer.concat(pixels), expected))) throw new Refuse('picture_damaged');
  return { bytes: Buffer.concat(parts), ...size! };
}
