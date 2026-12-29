/** Writes a ZIP while it is being sent, so the size of the export never has to fit in memory. */
import { crc32, createDeflateRaw } from 'node:zlib'

const u = (n: number, size: 2 | 4) => { const b = Buffer.alloc(size); if (size === 2) b.writeUInt16LE(n); else b.writeUInt32LE(n); return b }
const LIMIT = 0xffffffff
/** Names no file system trips over, and nobody can climb out of the folder with. */
export const safeName = (s: string, max = 80) => s.normalize('NFC').replace(/[\p{Cc}\p{Cf}\\/:*?"<>|]/gu, ' ').replace(/\s+/g, ' ').replace(/^[. ]+|[. ]+$/g, '').slice(0, max).trim() || 'ללא שם'

export function zip(out: (b: Buffer) => Promise<void>, at: Date) {
  const day = u(((at.getFullYear() - 1980) << 9) | ((at.getMonth() + 1) << 5) | at.getDate(), 2), time = u((at.getHours() << 11) | (at.getMinutes() << 5), 2), index: Buffer[] = [], taken = new Set<string>()
  let place = 0
  const put = async (b: Buffer) => { place += b.length; await out(b) }
  return {
    async add(path: string, parts: AsyncIterable<Buffer | string> | Iterable<Buffer | string>) {
      let name = path; for (let n = 2; taken.has(name.toLowerCase()); n++) name = path.replace(/(\.[^./]*)?$/, ` ${n}$1`)
      taken.add(name.toLowerCase())
      const label = Buffer.from(name), start = place, meta = [u(20, 2), u(0x808, 2), u(8, 2), time, day] // bit 3: sizes come after the data; bit 11: the name is UTF-8
      let crc = 0, size = 0, packed = 0
      await put(Buffer.concat([u(0x04034b50, 4), ...meta, u(0, 4), u(0, 4), u(0, 4), u(label.length, 2), u(0, 2), label]))
      const deflate = createDeflateRaw({ level: 6 }), feed = (async () => {
        for await (const p of parts) { const b = Buffer.from(p); crc = crc32(b, crc); size += b.length; if (deflate.destroyed) return; if (!deflate.write(b)) await new Promise<void>((ok) => { const f = () => { deflate.off('drain', f); deflate.off('close', f); ok() }; deflate.on('drain', f); deflate.on('close', f) }) }
        deflate.end()
      })().catch((e) => { deflate.destroy(e as Error) })
      for await (const b of deflate) { packed += b.length; await put(b) }
      await feed
      const sums = [u(crc, 4), u(packed, 4), u(size, 4)]
      if (place > LIMIT || size > LIMIT || index.length > 65_000) throw new Error('the export is too large for one file')
      await put(Buffer.concat([u(0x08074b50, 4), ...sums]))
      index.push(Buffer.concat([u(0x02014b50, 4), u(20, 2), ...meta, ...sums, u(label.length, 2), u(0, 2), u(0, 2), u(0, 2), u(0, 2), u(0, 4), u(start, 4), label]))
    },
    async end() { const start = place, all = Buffer.concat(index); await put(all); await put(Buffer.concat([u(0x06054b50, 4), u(0, 2), u(0, 2), u(index.length, 2), u(index.length, 2), u(all.length, 4), u(start, 4), u(0, 2)])) },
  }
}
