/**
 * apps/api/src/lib/webAddress.ts — which addresses on the internet we may call for an owner. Pure.
 *
 * The owner gives us a URL and we make the request from inside our own network, so the URL must never reach anything that is not
 * public: this machine, the database, a neighbour, or the cloud's metadata service. The text of the URL is checked when it is
 * saved; the ADDRESS it leads to is checked again when the connection is made (`adapters/webhook-http/client.ts`), because a
 * name can point somewhere else a minute later.
 *
 * IPv6 is an allow list (2000::/3 minus the parts that carry or tunnel something else). IPv4 is the list of blocks that are not
 * the public internet. What cannot be read is refused.
 */
import { isIP, isIPv4 } from 'node:net';

export const WEBHOOK_PORTS: readonly number[] = [443, 8443];

const V4_BLOCKS: readonly (readonly [string, number])[] = [
  ['0.0.0.0', 8], ['10.0.0.0', 8], ['100.64.0.0', 10], ['127.0.0.0', 8], ['169.254.0.0', 16], ['172.16.0.0', 12],
  ['192.0.0.0', 24], ['192.0.2.0', 24], ['192.88.99.0', 24], ['192.168.0.0', 16], ['198.18.0.0', 15], ['198.51.100.0', 24],
  ['203.0.113.0', 24], ['224.0.0.0', 4], ['240.0.0.0', 4],
  // Azure's in-guest metadata and DNS service sits on an address that looks public.
  ['168.63.129.16', 32],
];
const v4 = (ip: string): number => ip.split('.').reduce((n, x) => n * 256 + Number(x), 0);
const inV4 = (ip: number, [net, bits]: readonly [string, number]): boolean => {
  const size = 2 ** (32 - bits);
  return Math.floor(ip / size) === Math.floor(v4(net) / size);
};

/** Eight groups, or null. `isIP` has already accepted the shape. */
function v6Groups(ip: string): number[] | null {
  let s = ip.toLowerCase();
  const tail = /(\d+\.\d+\.\d+\.\d+)$/.exec(s);
  if (tail) { const n = v4(tail[1]!); s = s.slice(0, -tail[1]!.length) + `${Math.floor(n / 65536).toString(16)}:${(n % 65536).toString(16)}`; }
  const [head = '', rest] = s.split('::');
  const left = head === '' ? [] : head.split(':'), right = rest === undefined || rest === '' ? [] : rest.split(':');
  const gap = 8 - left.length - right.length;
  if (rest === undefined ? gap !== 0 : gap < 0) return null;
  const g = [...left, ...Array.from({ length: rest === undefined ? 0 : gap }, () => '0'), ...right].map((x) => parseInt(x, 16));
  return g.length === 8 && g.every((x) => Number.isInteger(x) && x >= 0 && x <= 0xffff) ? g : null;
}

export function isPublicAddress(ip: string): boolean {
  if (ip.includes('%') || isIP(ip) === 0) return false;           // a scoped (`fe80::1%eth0`) or unreadable address
  if (isIPv4(ip)) { const n = v4(ip); return !V4_BLOCKS.some((b) => inV4(n, b)); }
  const g = v6Groups(ip);
  if (!g) return false;
  // Only global unicast. That alone refuses ::1, ::, fe80::, fc00::/7, ff00::, IPv4-mapped (::ffff:a.b.c.d) and NAT64 (64:ff9b::).
  if ((g[0]! & 0xe000) !== 0x2000) return false;
  if (g[0] === 0x2002) return false;                              // 6to4: carries an IPv4 address
  if (g[0] === 0x2001 && g[1]! < 0x0200) return false;            // 2001::/23: Teredo, ORCHID, protocol assignments
  if (g[0] === 0x2001 && g[1] === 0x0db8) return false;           // documentation
  if (g[0] === 0x3fff && g[1]! < 0x1000) return false;            // documentation
  return true;
}

export type UrlProblem = 'url_invalid' | 'url_not_https' | 'url_port' | 'url_credentials' | 'url_private' | 'url_too_long';

const LOCAL_NAMES = /(^|\.)(localhost|local|internal|intranet|lan|home|corp|localdomain|home\.arpa|test|example|invalid|onion)$/;

/** The text alone. A name that passes can still lead to a private address: that is refused when we connect. */
export function checkWebhookUrl(raw: unknown): { ok: true; url: string; host: string } | { ok: false; problem: UrlProblem } {
  if (typeof raw !== 'string' || raw.trim() === '') return { ok: false, problem: 'url_invalid' };
  const text = raw.trim();
  if (text.length > 500) return { ok: false, problem: 'url_too_long' };
  let u: URL;
  try { u = new URL(text); } catch { return { ok: false, problem: 'url_invalid' }; }
  if (u.protocol !== 'https:') return { ok: false, problem: 'url_not_https' };
  if (u.username !== '' || u.password !== '') return { ok: false, problem: 'url_credentials' };
  if (!WEBHOOK_PORTS.includes(u.port === '' ? 443 : Number(u.port))) return { ok: false, problem: 'url_port' };
  const host = u.hostname.replace(/^\[|\]$/g, '').replace(/\.$/, '');
  // The URL parser has already turned 127.1, 0x7f000001 and 2130706433 into 127.0.0.1.
  if (isIP(host) !== 0) { if (!isPublicAddress(host)) return { ok: false, problem: 'url_private' }; }
  else if (!host.includes('.') || LOCAL_NAMES.test(host)) return { ok: false, problem: 'url_private' };
  u.hash = '';
  return u.href.length > 500 ? { ok: false, problem: 'url_too_long' } : { ok: true, url: u.href, host };
}
