/** Address checks shared by manual entry, inline edit and import. Pure functions. */
export const clean = (s: string) => s.replace(/[\u200e\u200f\u202a-\u202e\u2066-\u2069\ufeff]/g, '').trim().replace(/^<|>$|[,;]$/g, '').trim().toLowerCase()

/** Reads `Name <address>` and `mailto:address`, the forms address books copy. */
export function extract(raw: string): { email: string; name: string } {
  const m = raw.match(/^\s*"?([^"<>]*)"?\s*<\s*([^<>\s]+)\s*>\s*$/), s = m ? m[2] : raw.trim()
  return { email: s.replace(/^mailto:([^?]*).*$/i, '$1'), name: m && !m[1].includes('@') ? m[1].trim() : '' }
}

export function addressError(raw: string): string | undefined {
  const s = clean(raw)
  if (!s) return 'חסרה כתובת'
  if (/\s/.test(s)) return 'יש רווח בתוך הכתובת'
  if ((s.match(/@/g) ?? []).length !== 1) return s.includes('@') ? 'יש יותר מ־@ אחד' : 'חסר הסימן @'
  const [local, domain] = s.split('@')
  if (!local) return 'חסר שם לפני ה־@'
  if (/[^\x20-\x7e]/.test(s)) return 'יש אותיות שאינן באנגלית'
  if (s.length > 254 || local.length > 64 || !/^[a-z0-9.!#$%&'*+/=?^_`{|}~-]+$/.test(local) || /^\.|\.$|\.\./.test(local)) return 'הכתובת אינה תקינה'
  if (!domain.includes('.')) return 'חסרה סיומת, למשל ‎.com'
  if (!/^([a-z0-9]([a-z0-9-]*[a-z0-9])?\.)+[a-z]{2,}$/.test(domain)) return 'הסיומת אינה תקינה'
}

const KNOWN = ['gmail.com', 'walla.co.il', 'walla.com', 'outlook.com', 'hotmail.com', 'yahoo.com', 'bezeqint.net', 'netvision.net.il', '012.net.il', 'zahav.net.il', 'icloud.com', 'example.com', 'example.org', 'example.net']
/** Edit distance in which swapping two neighbouring letters counts as one mistake. */
export function distance(a: string, b: string) {
  const d = Array.from({ length: a.length + 1 }, (_, i) => [i, ...Array<number>(b.length).fill(0)])
  for (let j = 1; j <= b.length; j++) d[0][j] = j
  for (let i = 1; i <= a.length; i++) for (let j = 1; j <= b.length; j++) {
    d[i][j] = Math.min(d[i - 1][j] + 1, d[i][j - 1] + 1, d[i - 1][j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1))
    if (i > 1 && j > 1 && a[i - 1] === b[j - 2] && a[i - 2] === b[j - 1]) d[i][j] = Math.min(d[i][j], d[i - 2][j - 2] + 1)
  }
  return d[a.length][b.length]
}
const nearest = new Map<string, string | undefined>() // lists repeat a few domains thousands of times
/** A likely intended address when the domain is one or two slips away from a familiar one. Never applied automatically. */
export function suggestion(raw: string): string | undefined {
  const s = clean(raw), at = s.lastIndexOf('@')
  if (at < 1) return
  const domain = s.slice(at + 1).replace(/,/g, '.')
  if (KNOWN.includes(domain)) return domain === s.slice(at + 1) ? undefined : s.slice(0, at + 1) + domain
  if (!nearest.has(domain)) {
    const best = KNOWN.map((k) => ({ k, d: distance(domain, k) })).sort((a, b) => a.d - b.d)[0]
    nearest.set(domain, best.d <= (best.k.length > 9 ? 2 : 1) ? best.k : undefined)
  }
  const fixed = nearest.get(domain)
  return fixed && s.slice(0, at + 1) + fixed
}
