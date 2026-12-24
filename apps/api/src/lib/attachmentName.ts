/**
 * apps/api/src/lib/attachmentName.ts — the header that makes a browser save a file, under a name somebody else typed.
 *
 * `attachment` always, so nothing is ever shown inside our own site. The name loses what can end a header or point at a folder,
 * and the invisible direction marks that make `x\u202Efdp.exe` read as a PDF.
 */
export function attachmentHeader(name: string): string {
  const safe = name.normalize('NFC').replace(/[\p{Cc}\p{Cf}\p{Cs}\u2028\u2029]/gu, '').replace(/[\\/]/g, '_').trim();
  const clean = [...safe].slice(-200).join('') || 'file';   // a long one keeps its ending
  const utf8 = encodeURIComponent(clean).replace(/['()*]/g, (c) => `%${c.charCodeAt(0).toString(16).toUpperCase()}`);
  // The plain form is for a client that cannot read the other one: letters it may hold, and no quote to close it early.
  const plain = clean.replace(/[^A-Za-z0-9._ -]/g, '_');
  return `attachment; filename="${plain}"; filename*=UTF-8''${utf8}`;
}
