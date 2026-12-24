/**
 * apps/api/src/domain/forms/limits.ts: a form is a machine that mails whoever a stranger names, so every attempt is counted
 * BEFORE anything is stored, in the database (`rate_counters`, system role), whatever process answers it.
 *
 * Generous per network address: a filtered provider puts thousands of homes behind a few of them. Strict per mail address,
 * across this account and across all of them: that is the person who would be bombed.
 */
import type { Tx } from '../../db/pool.ts';
import { hashEmail } from '../../lib/ids.ts';

const HOUR = 3_600, DAY = 86_400;
export const FORM_RATE = { ip: 60, addressTenant: 3, addressAnywhere: 6, form: 300, tenant: 1_000 } as const;

/** One person, whatever they add after a `+` (and Gmail's dots): `a.b+7@gmail.com` is `ab@gmail.com`. For counting only. */
export function countedAddress(email: string): string {
  const at = email.lastIndexOf('@');
  const domain = email.slice(at + 1).toLowerCase();
  let local = email.slice(0, at).toLowerCase().replace(/\+.*$/, '');
  if (domain === 'gmail.com' || domain === 'googlemail.com') local = local.replace(/\./g, '');
  return `${local}@${domain === 'googlemail.com' ? 'gmail.com' : domain}`;
}

/** An IPv6 customer owns at least a /64: count that, not each of its addresses. */
export function countedIp(ip: string): string {
  const v4 = /^(?:::ffff:)?(\d+\.\d+\.\d+\.\d+)$/i.exec(ip);
  if (v4) return v4[1]!;
  const [left = '', right] = ip.toLowerCase().split('::');
  const l = left.split(':').filter(Boolean), r = (right ?? '').split(':').filter(Boolean);
  const full = right === undefined ? l : [...l, ...Array<string>(Math.max(0, 8 - l.length - r.length)).fill('0'), ...r];
  return full.slice(0, 4).map((x) => x.replace(/^0+(?=.)/, '')).join(':');
}

/**
 * The row is dated by the END of its window, unlike the mail gate's: the counters are swept two hours after their date, and
 * a day's count must outlive its day. (Dated by its start, "three a day" would silently be "three in two hours".)
 */
async function bump(tx: Tx, key: string, seconds: number, at: Date): Promise<number> {
  const end = new Date((Math.floor(at.getTime() / (seconds * 1000)) + 1) * seconds * 1000);
  const r = await tx.query<{ count: number }>(
    `INSERT INTO rate_counters (scope_key, window_start, count) VALUES ($1, $2, 1)
     ON CONFLICT (scope_key, window_start) DO UPDATE SET count = rate_counters.count + 1 RETURNING count`, [key, end]);
  return r.rows[0]!.count;
}

export type LimitDecision = 'ok' | 'busy' | 'address';

/** `busy` is said out loud; `address` never is: the page answers as if the mail had gone, or a stranger could learn who was asked for today. */
export async function takeAttempt(tx: Tx, input: { ip: string; email: string; formId: string; tenantId: string; at: Date }): Promise<LimitDecision> {
  const { at } = input;
  if (await bump(tx, `form-ip:${countedIp(input.ip)}`, HOUR, at) > FORM_RATE.ip) return 'busy';
  const who = hashEmail(countedAddress(input.email));
  const here = await bump(tx, `form-address:${input.tenantId}:${who}`, DAY, at);
  if (here > FORM_RATE.addressTenant) return 'address';
  if (await bump(tx, `form-address:${who}`, DAY, at) > FORM_RATE.addressAnywhere) return 'address';
  if (await bump(tx, `form:${input.formId}`, HOUR, at) > FORM_RATE.form) return 'busy';
  if (await bump(tx, `form-tenant:${input.tenantId}`, DAY, at) > FORM_RATE.tenant) return 'busy';
  return 'ok';
}
