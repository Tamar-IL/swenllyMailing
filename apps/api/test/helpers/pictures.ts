/** Real picture bytes for tests: a small JPEG, a PNG of any size built here, and a JPEG that carries a place (EXIF GPS). */
import { crc32, deflateSync } from 'node:zlib';
import type { TestApp } from './app.ts';
import type { ApiResponse, Session } from './dashboard.ts';

export const JPEG = Buffer.from('/9j/4AAQSkZJRgABAQAAAQABAAD/2wBDAA0JCgsKCA0LCgsODg0PEyAVExISEyccHhcgLikxMC4pLSwzOko+MzZGNywtQFdBRkxOUlNSMj5aYVpQYEpRUk//2wBDAQ4ODhMREyYVFSZPNS01T09PT09PT09PT09PT09PT09PT09PT09PT09PT09PT09PT09PT09PT09PT09PT09PT0//wAARCAAeACgDASIAAhEBAxEB/8QAHwAAAQUBAQEBAQEAAAAAAAAAAAECAwQFBgcICQoL/8QAtRAAAgEDAwIEAwUFBAQAAAF9AQIDAAQRBRIhMUEGE1FhByJxFDKBkaEII0KxwRVS0fAkM2JyggkKFhcYGRolJicoKSo0NTY3ODk6Q0RFRkdISUpTVFVWV1hZWmNkZWZnaGlqc3R1dnd4eXqDhIWGh4iJipKTlJWWl5iZmqKjpKWmp6ipqrKztLW2t7i5usLDxMXGx8jJytLT1NXW19jZ2uHi4+Tl5ufo6erx8vP09fb3+Pn6/8QAHwEAAwEBAQEBAQEBAQAAAAAAAAECAwQFBgcICQoL/8QAtREAAgECBAQDBAcFBAQAAQJ3AAECAxEEBSExBhJBUQdhcRMiMoEIFEKRobHBCSMzUvAVYnLRChYkNOEl8RcYGRomJygpKjU2Nzg5OkNERUZHSElKU1RVVldYWVpjZGVmZ2hpanN0dXZ3eHl6goOEhYaHiImKkpOUlZaXmJmaoqOkpaanqKmqsrO0tba3uLm6wsPExcbHyMnK0tPU1dbX2Nna4uPk5ebn6Onq8vP09fb3+Pn6/9oADAMBAAIRAxEAPwDm/wDj/wD+vv8A9Hf/AGf/AKF/vfeqUVb/AOP/AP6+/wD0d/8AZ/8AoX+997m29D29ipRRRVDCiiigAooooAlnn8/a7r++/jfP3/Qkevqe/wBckxUUUJWAKKKKAP/Z', 'base64');

const segment = (marker: number, body: Buffer): Buffer => { const h = Buffer.from([0xff, marker, 0, 0]); h.writeUInt16BE(body.length + 2, 2); return Buffer.concat([h, body]); };
export const GPS_WORDS = 'GPS-31.7767N-35.2345E';
/** The same picture, as a phone would save it: a place in EXIF, a comment, and bytes after the end. */
export const JPEG_WITH_PLACE = Buffer.concat([
  JPEG.subarray(0, 2), segment(0xe1, Buffer.from(`Exif\0\0${GPS_WORDS}`)), segment(0xfe, Buffer.from('secret comment')), JPEG.subarray(2), Buffer.from('<script>trailing</script>'),
]);

const chunk = (type: string, data: Buffer): Buffer => {
  const body = Buffer.concat([Buffer.from(type, 'latin1'), data]), len = Buffer.alloc(4), crc = Buffer.alloc(4);
  len.writeUInt32BE(data.length); crc.writeUInt32BE(crc32(body)); return Buffer.concat([len, body, crc]);
};
/** An RGB PNG. `noise` fills it with bytes that do not compress, to reach a wanted size. */
export function png(width: number, height: number, opts: { seed?: number; noise?: boolean; text?: string } = {}): Buffer {
  const head = Buffer.alloc(13); head.writeUInt32BE(width, 0); head.writeUInt32BE(height, 4); head.set([8, 2, 0, 0, 0], 8);
  let x = (opts.seed ?? 1) >>> 0 || 1;
  const raw = Buffer.alloc((width * 3 + 1) * height, (opts.seed ?? 1) % 251);
  for (let y = 0; y < height; y++) {
    const row = y * (width * 3 + 1); raw[row] = 0;
    if (opts.noise) for (let i = 1; i <= width * 3; i++) { x ^= x << 13; x >>>= 0; x ^= x >>> 17; x ^= x << 5; x >>>= 0; raw[row + i] = x & 255; }
  }
  return Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), chunk('IHDR', head),
    ...(opts.text ? [chunk('tEXt', Buffer.from(`Comment\0${opts.text}`, 'latin1'))] : []), chunk('IDAT', deflateSync(raw)), chunk('IEND', Buffer.alloc(0))]);
}

export type Picture = { id: string; name: string; altText: string; width: number; height: number; sizeBytes: number; sha256: string; usedIn: number };
/** Through the real route, as the browser sends it. */
export async function addPicture(t: TestApp, s: Session, bytes: Buffer, o: { name?: string; altText?: string } = {}): Promise<ApiResponse<{ picture: Picture; error?: string }>> {
  const b = 'swenllypictures', field = (k: string, v: string): string => `--${b}\r\nContent-Disposition: form-data; name="${k}"\r\n\r\n${v}\r\n`;
  const payload = Buffer.concat([Buffer.from(`${field('name', o.name ?? 'שלט.jpg')}${field('altText', o.altText ?? 'שלט החנות')}--${b}\r\nContent-Disposition: form-data; name="file"; filename="x.jpg"\r\nContent-Type: image/svg+xml\r\n\r\n`), bytes, Buffer.from(`\r\n--${b}--\r\n`)]);
  const r = await t.app.http.inject({ method: 'POST', url: '/api/pictures', headers: { cookie: s.cookie, 'x-swenlly-csrf': s.csrfToken, 'content-type': `multipart/form-data; boundary=${b}` }, payload });
  let body: unknown = r.body; try { body = JSON.parse(r.body); } catch { /* a 413 before the handler */ }
  return { status: r.statusCode, body: body as { picture: Picture } };
}
