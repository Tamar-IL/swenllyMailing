/**
 * apps/api/src/domain/forms/stamp.ts: the hidden field of a form page. Sealed (AES-256-GCM) by a key of its own derived from
 * the session secret, so it proves that WE showed this form, this version, at this time, and nobody can write or read one.
 *
 * On the "one more press" page it also carries what the reader typed. That page is for a submission that came without a
 * usable stamp: from a form pasted into the owner's own site, from a page left open since yesterday, or from hands (or a
 * robot) faster than a person. It shows the consent sentence from us, and keeps the values out of our database and out of the markup.
 */
import { createCipheriv, createDecipheriv, hkdfSync, randomBytes } from 'node:crypto';

export const STAMP_MIN_MS = 2_000;
export const SECOND_STEP_MIN_MS = 1_000;
export const STAMP_MAX_MS = 24 * 3_600_000;

export type Typed = { email: string; name: string | null; fields: Record<string, string>; groups: string[] };
export type Stamp = { form: string; version: number; at: number; typed?: Typed };

const keyOf = (secret: string): Buffer => Buffer.from(hkdfSync('sha256', secret, 'swenlly', 'signup-form-stamp-v1', 32));

export function seal(secret: string, stamp: Stamp): string {
  const iv = randomBytes(12);
  const c = createCipheriv('aes-256-gcm', keyOf(secret), iv);
  const body = Buffer.concat([c.update(JSON.stringify(stamp), 'utf8'), c.final()]);
  return Buffer.concat([iv, c.getAuthTag(), body]).toString('base64url');
}

function open(secret: string, sealed: string): Stamp | null {
  try {
    const raw = Buffer.from(sealed, 'base64url');
    if (raw.length < 29) return null;
    const d = createDecipheriv('aes-256-gcm', keyOf(secret), raw.subarray(0, 12), { authTagLength: 16 });
    d.setAuthTag(raw.subarray(12, 28));
    return JSON.parse(Buffer.concat([d.update(raw.subarray(28)), d.final()]).toString('utf8')) as Stamp;
  } catch { return null; }
}

export type StampReading = { kind: 'ok'; stamp: Stamp } | { kind: 'unusable'; typed: Typed | null };

/** `unusable` = show the second step. It never fails a person: what they typed (when the stamp carried it) goes with them. */
export function readStamp(secret: string, sealed: string | null, form: string, now: Date): StampReading {
  const s = sealed ? open(secret, sealed) : null;
  if (!s || s.form !== form) return { kind: 'unusable', typed: null };
  const age = now.getTime() - s.at;
  if (age < (s.typed ? SECOND_STEP_MIN_MS : STAMP_MIN_MS) || age > STAMP_MAX_MS) return { kind: 'unusable', typed: s.typed ?? null };
  return { kind: 'ok', stamp: s };
}
