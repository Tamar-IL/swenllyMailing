/**
 * apps/web/src/lib/qr.ts — the signup kit's QR code: a `mailto:` link as a matrix and as SVG.
 * The encoding is `qrcode-generator` (byte mode, level M: a printed code survives a smudge); this file
 * only turns its modules into one path, so the same string is shown, downloaded and printed.
 */
import qrcode from 'qrcode-generator';

/** `mailto:` with a percent-encoded subject, so the payload stays ASCII and every phone reads it alike. */
export const mailtoLink = (address: string, subject: string): string =>
  `mailto:${address}?subject=${encodeURIComponent(subject)}`;

export function qrMatrix(text: string): boolean[][] {
  const q = qrcode(0, 'M');
  q.addData(text, 'Byte');
  q.make();
  const n = q.getModuleCount();
  return Array.from({ length: n }, (_, r) => Array.from({ length: n }, (_, c) => q.isDark(r, c)));
}

/** The quiet zone the standard asks for: four modules on each side. */
export const QUIET = 4;

export function qrPath(matrix: boolean[][]): string {
  let d = '';
  matrix.forEach((row, y) => {
    for (let x = 0; x < row.length; x += 1) {
      if (!row[x]) continue;
      let end = x;
      while (row[end + 1]) end += 1;
      d += `M${x + QUIET} ${y + QUIET}h${end - x + 1}v1h-${end - x + 1}z`;
      x = end;
    }
  });
  return d;
}

/** A standalone file: black on white whatever the screen theme, because it is going onto paper. */
export function qrSvg(text: string, pixels = 1024): string {
  const m = qrMatrix(text);
  const size = m.length + QUIET * 2;
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${pixels}" height="${pixels}" viewBox="0 0 ${size} ${size}" shape-rendering="crispEdges">`
    + `<rect width="${size}" height="${size}" fill="#fff"/><path d="${qrPath(m)}" fill="#000"/></svg>`;
}

/** The button an owner pastes into a website. Inline styles only: it lives on somebody else's page. */
export function mailtoButtonHtml(address: string, subject: string, label: string): string {
  const esc = (s: string): string => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
  return `<a dir="rtl" href="${esc(mailtoLink(address, subject))}" style="display:inline-block;padding:12px 24px;background:#0f4c81;color:#ffffff;border-radius:6px;font-family:Arial,sans-serif;font-size:16px;text-decoration:none">${esc(label)}</a>`;
}
