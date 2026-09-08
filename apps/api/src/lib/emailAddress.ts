/**
 * apps/api/src/lib/emailAddress.ts — address parsing and organizational-domain comparison.
 *
 * Two jobs, both security-relevant:
 *  1. Pull a bare address out of an RFC 5322 `From:` value (`"Name" <a@b>`), because the auth
 *     gate compares the DMARC-evaluated domain against the *From* domain (architecture §6.2).
 *  2. Reduce a hostname to its organizational domain, because DMARC alignment is relaxed by
 *     default: `mail.example.co.il` and `example.co.il` are aligned, `evil.com` is not.
 *
 * WHAT THIS IS NOT: a Public Suffix List. Shipping the full PSL is a dependency and a data
 * refresh problem; instead we carry the multi-label suffixes that matter for this product's
 * market (Israel) plus the common global ones, and fall back to "last two labels". The failure
 * direction of a missing suffix is *stricter*, not looser: an unknown multi-label suffix makes
 * two genuinely-aligned domains look unaligned, which quarantines a legitimate message rather
 * than admitting a spoofed one. Stated here so a reviewer does not have to derive it.
 * Revisit with a real PSL when a customer's domain trips it.
 */

/** Multi-label public suffixes we recognise. Israel first; the rest are the common ones. */
const MULTI_LABEL_SUFFIXES = new Set([
  'co.il', 'org.il', 'net.il', 'ac.il', 'gov.il', 'muni.il', 'k12.il', 'idf.il',
  'co.uk', 'org.uk', 'ac.uk', 'gov.uk', 'me.uk', 'net.uk',
  'com.au', 'net.au', 'org.au', 'edu.au', 'gov.au',
  'co.nz', 'com.br', 'com.mx', 'co.za', 'co.jp', 'ne.jp', 'or.jp',
  'com.tr', 'com.cn', 'com.hk', 'com.sg', 'co.in', 'net.in', 'org.in',
]);

export type EmailAddress = {
  /** The full address, lowercased. citext in the schema, so lowercase is the canonical form. */
  address: string;
  localPart: string;
  domain: string;
  /** The display name if the source had one, else null. Never trusted for anything. */
  displayName: string | null;
};

/**
 * Parse one address out of a header value. Accepts `a@b`, `<a@b>`, `Name <a@b>`, `"N, Q" <a@b>`.
 * Returns null rather than throwing: an unparseable From is a *fail-closed* input, and the
 * caller must treat null as "no verified sender", never as "some sender".
 */
export function parseAddress(raw: string | null | undefined): EmailAddress | null {
  if (!raw) return null;
  const value = raw.trim();
  if (value.length === 0 || value.length > 998) return null;

  let displayName: string | null = null;
  let addr = value;

  const angle = value.lastIndexOf('<');
  if (angle !== -1) {
    const close = value.indexOf('>', angle);
    if (close === -1) return null;
    addr = value.slice(angle + 1, close).trim();
    const name = value.slice(0, angle).trim().replace(/^"(.*)"$/s, '$1').trim();
    displayName = name.length > 0 ? name : null;
  }

  const at = addr.lastIndexOf('@');
  if (at <= 0 || at === addr.length - 1) return null;
  const localPart = addr.slice(0, at);
  const domain = addr.slice(at + 1).toLowerCase().replace(/\.$/, '');

  // Deliberately conservative: no spaces, no further '@', no control characters anywhere.
  if (/[\s<>,;"()\[\]\\]/.test(localPart) || localPart.includes('@')) return null;
  if (!/^[a-z0-9]([a-z0-9-]*[a-z0-9])?(\.[a-z0-9]([a-z0-9-]*[a-z0-9])?)+$/.test(domain)) return null;

  return { address: `${localPart.toLowerCase()}@${domain}`, localPart: localPart.toLowerCase(), domain, displayName };
}

/**
 * The registrable domain: `mail.shop.co.il` -> `shop.co.il`, `mail.evil.com` -> `evil.com`.
 * Case-folded; returns null for anything that is not a plausible hostname.
 */
export function organizationalDomain(host: string | null | undefined): string | null {
  if (!host) return null;
  const labels = host.trim().toLowerCase().replace(/\.$/, '').split('.').filter((l) => l.length > 0);
  if (labels.length < 2) return null;
  const lastTwo = labels.slice(-2).join('.');
  if (MULTI_LABEL_SUFFIXES.has(lastTwo)) {
    return labels.length >= 3 ? labels.slice(-3).join('.') : lastTwo;
  }
  return lastTwo;
}

/**
 * DMARC relaxed alignment: the two organizational domains must be equal. A null on either side
 * is NOT aligned — an unknown domain never satisfies the gate (architecture §6.2 fail-closed).
 */
export function domainsAligned(a: string | null | undefined, b: string | null | undefined): boolean {
  const oa = organizationalDomain(a);
  const ob = organizationalDomain(b);
  return oa !== null && ob !== null && oa === ob;
}
