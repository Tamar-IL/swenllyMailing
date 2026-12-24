/**
 * apps/api/src/domain/forms/limits.ts: a form is a machine that mails whoever a stranger names, so every attempt is counted
 * BEFORE anything is stored, in the database (`rate_counters`, system role), whatever process answers it.
 *
 * Counted per mail address (the person who would be bombed), per network, per form, per account and for the whole platform.
 * The network and the account start LOW and grow with people who really answered "yes": a stranger's list does not answer, a
 * shop's own readers do, and a filtered provider with thousands of homes behind one address earns its room the same way.
 * A "yes" is counted once per person, and only a few per private mail domain, so one mailbox with many names earns nothing.
 */
import type { Tx } from '../../db/pool.ts';
import { hashEmail } from '../../lib/ids.ts';

const HOUR = 3_600, DAY = 86_400;
export const FORM_RATE = {
  /** A day, per network, over the whole platform: `start`, and with proven answers up to `max`. An hour gets a fifth of it. */
  network: { v4: { start: 300, max: 1_500 }, v64: { start: 100, max: 600 }, v56: { start: 200, max: 1_000 }, v48: { start: 300, max: 1_500 } },
  networkPerYes: 3,
  addressTenant: 3, addressAnywhere: 6,
  /** An hour, per form. */
  form: 300,
  /** A day, per account. One network may take at most half of it. */
  tenant: { start: 100, max: 2_000 }, tenantPerYes: 4,
  platform: 5_000,
  yesPerDomain: 10,
} as const;
/** How long a "yes" counts: this long at least, twice as long at most. */
const YES_DAYS = 14;
/** Mail anybody can have one of, but not a hundred of. Every other domain may be one person's. */
const EVERYBODYS = new Set(['gmail.com', 'hotmail.com', 'outlook.com', 'outlook.co.il', 'live.com', 'yahoo.com', 'icloud.com', 'walla.co.il', 'walla.com', 'bezeqint.net', '012.net.il', 'netvision.net.il', '013.net', '013net.net', 'zahav.net.il', 'neto.net.il', 'okmail.co.il']);

/** One person, whatever they add after a `+` (and Gmail's dots): `a.b+7@gmail.com` is `ab@gmail.com`. For counting and refusing only. In SQL: `address_key` (0403). */
export function countedAddress(email: string): string {
  const at = email.lastIndexOf('@');
  const domain = email.slice(at + 1).toLowerCase();
  let local = email.slice(0, at).toLowerCase().replace(/(.)\+.*$/, '$1');
  if (domain === 'gmail.com' || domain === 'googlemail.com') local = local.replace(/\./g, '');
  return `${local}@${domain === 'googlemail.com' ? 'gmail.com' : domain}`;
}

type Network = { key: string; start: number; max: number };
/** The networks an address belongs to. IPv6 is handed out by the /64, the /56 and the /48, so each is counted: changing one's /64 buys nothing. */
export function networksOf(ip: string): Network[] {
  const net = (name: string, size: { start: number; max: number }): Network => ({ key: hashEmail(`net:${name}`), ...size });
  const v4 = /^(?:::ffff:)?(\d+\.\d+\.\d+\.\d+)$/i.exec(ip);
  if (v4) return [net(v4[1]!, FORM_RATE.network.v4)];
  const [left = '', right] = ip.toLowerCase().split('::');
  const l = left.split(':').filter(Boolean), r = (right ?? '').split(':').filter(Boolean);
  const full = (right === undefined ? l : [...l, ...Array<string>(Math.max(0, 8 - l.length - r.length)).fill('0'), ...r]).map((x) => x.padStart(4, '0'));
  const bits = full.join('');
  return [net(`${bits.slice(0, 16)}/64`, FORM_RATE.network.v64), net(`${bits.slice(0, 14)}/56`, FORM_RATE.network.v56), net(`${bits.slice(0, 12)}/48`, FORM_RATE.network.v48)];
}

const windowEnd = (at: Date, seconds: number): number => (Math.floor(at.getTime() / (seconds * 1000)) + 1) * seconds * 1000;
/**
 * The row is dated by the END of its window, unlike the mail gate's: the counters are swept two hours after their date, and
 * a day's count must outlive its day. (Dated by its start, "three a day" would silently be "three in two hours".)
 */
async function bump(tx: Tx, key: string, seconds: number, at: Date, keepFor = 0): Promise<number> {
  const r = await tx.query<{ count: number }>(
    `INSERT INTO rate_counters (scope_key, window_start, count) VALUES ($1, $2, 1)
     ON CONFLICT (scope_key, window_start) DO UPDATE SET count = rate_counters.count + 1 RETURNING count`, [key, new Date(windowEnd(at, seconds) + keepFor * 1000)]);
  return r.rows[0]!.count;
}
/** Proven answers of an account or a network, this window's and the one before. */
async function yesOf(tx: Tx, scope: string, at: Date): Promise<number> {
  return Number((await tx.query<{ n: string }>(`SELECT coalesce(sum(count), 0)::text AS n FROM rate_counters WHERE scope_key = $1 AND window_start > $2`, [`form-yes:${scope}`, at])).rows[0]!.n);
}
const grown = (size: { start: number; max: number }, perYes: number, yes: number): number => Math.min(size.max, size.start + perYes * yes);

/**
 * The account's one day of confirmation mails to people who did not write first: its forms and its API keys (`publicapi/invites.ts`)
 * spend it together, and a "yes" to either makes it grow.
 */
export type AccountPlace = { used: number; room: number; retryAfterSeconds: number };
export async function accountPlace(tx: Tx, tenantId: string, at: Date): Promise<AccountPlace> {
  const ends = windowEnd(at, DAY);
  const r = await tx.query<{ count: number }>(`SELECT count FROM rate_counters WHERE scope_key = $1 AND window_start = $2`, [`form-tenant:${tenantId}`, new Date(ends)]);
  return { used: r.rows[0]?.count ?? 0, room: grown(FORM_RATE.tenant, FORM_RATE.tenantPerYes, await yesOf(tx, `tenant:${tenantId}`, at)), retryAfterSeconds: Math.ceil((ends - at.getTime()) / 1000) };
}
export async function takeAccountPlace(tx: Tx, tenantId: string, at: Date): Promise<AccountPlace> {
  await bump(tx, `form-tenant:${tenantId}`, DAY, at);
  return accountPlace(tx, tenantId, at);
}

/**
 * `busy` is said out loud, with the way to join by mail. `over_address` never is, or a stranger could learn who was asked for
 * today: the request goes the whole way of any other (counted, stored, queued) and is dropped there.
 */
export type LimitDecision = { kind: 'ok' } | { kind: 'over_address' } | { kind: 'busy'; ceiling: 'network' | 'form' | 'tenant' | 'platform' };

export async function takeAttempt(tx: Tx, input: { ip: string; email: string; formId: string; tenantId: string; at: Date }): Promise<LimitDecision> {
  const { at } = input;
  const nets = networksOf(input.ip);
  for (const n of nets) {
    const cap = grown(n, FORM_RATE.networkPerYes, await yesOf(tx, `net:${n.key}`, at));
    if (await bump(tx, `form-net-hour:${n.key}`, HOUR, at) > cap / 5) return { kind: 'busy', ceiling: 'network' };
    if (await bump(tx, `form-net-day:${n.key}`, DAY, at) > cap) return { kind: 'busy', ceiling: 'network' };
  }
  const who = hashEmail(countedAddress(input.email));
  const here = await bump(tx, `form-address:${input.tenantId}:${who}`, DAY, at);
  const anywhere = await bump(tx, `form-address:${who}`, DAY, at);
  if (await bump(tx, `form:${input.formId}`, HOUR, at) > FORM_RATE.form) return { kind: 'busy', ceiling: 'form' };
  const { room } = await accountPlace(tx, input.tenantId, at);
  // By the widest network: one place must not be able to use up the shop's day.
  if (await bump(tx, `form-tenant-net:${input.tenantId}:${nets.at(-1)!.key}`, DAY, at) > room / 2) return { kind: 'busy', ceiling: 'network' };
  if ((await takeAccountPlace(tx, input.tenantId, at)).used > room) return { kind: 'busy', ceiling: 'tenant' };
  if (await bump(tx, 'form-platform', DAY, at) > FORM_RATE.platform) return { kind: 'busy', ceiling: 'platform' };
  return here > FORM_RATE.addressTenant || anywhere > FORM_RATE.addressAnywhere ? { kind: 'over_address' } : { kind: 'ok' };
}

/** What the queue carries about a "yes": hashes only. */
export type Yes = { who: string; domain: string | null; networks: string[] };
export function yesFrom(email: string, ip: string | null): Yes {
  const counted = countedAddress(email), domain = counted.slice(counted.lastIndexOf('@') + 1);
  return { who: hashEmail(counted), domain: EVERYBODYS.has(domain) ? null : hashEmail(`domain:${domain}`), networks: ip ? networksOf(ip).map((n) => n.key) : [] };
}
/** Somebody joined: the account and the network they came from have earned a little more room. */
export async function creditYes(tx: Tx, tenantId: string, yes: Yes, at: Date): Promise<void> {
  const window = YES_DAYS * DAY;
  for (const scope of [`tenant:${tenantId}`, ...yes.networks.map((n) => `net:${n}`)]) {
    if (await bump(tx, `form-yes-who:${scope}:${yes.who}`, window, at, window) > 1) continue;
    if (yes.domain !== null && await bump(tx, `form-yes-domain:${scope}:${yes.domain}`, window, at, window) > FORM_RATE.yesPerDomain) continue;
    await bump(tx, `form-yes:${scope}`, window, at, window);
  }
}
