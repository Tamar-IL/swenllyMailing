/** HTML to words. Every step is linear: this runs on mail from anyone, before anything is verified. */
export function words(html: string) {
  let s = html.slice(0, 200_000)
  for (const tag of ['style', 'script']) { const low = s.toLowerCase(); let out = '', at = 0; for (;;) { const a = low.indexOf('<' + tag, at); if (a < 0) { out += s.slice(at); break } out += s.slice(at, a); const b = low.indexOf(`</${tag}`, a); if (b < 0) break; at = b } s = out }
  return s.replace(/<(br|\/p|\/div)[^<>]*>/gi, '\n').replace(/<[^<>]*>/g, ' ').replace(/&nbsp;/g, ' ').replace(/&amp;/g, '&')
}
