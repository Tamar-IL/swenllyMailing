/**
 * apps/api/src/lib/secrets.ts — password hashing, session ids, and the numeric codes that
 * replace every link in this product (architecture §7.1, decision A9).
 *
 * Three primitives, each with one rule that is easy to get wrong:
 *
 *  1. **Passwords: argon2id.** Parameters are the OWASP baseline (19 MiB, t=2, p=1) and live
 *     here, not at the call site, so a future tune is one edit. `verifyPassword` swallows the
 *     library's "invalid hash" error into `false` — a corrupt stored hash must be a failed
 *     login, never a 500 that tells an attacker they found an interesting account.
 *
 *  2. **Session ids: 128 random bits, stored HASHED.** The cookie carries the raw value; the
 *     `sessions` row carries `sha256(value)`. A database read therefore cannot mint a cookie,
 *     which is the entire point of hashing something that is already random — the threat is a
 *     leaked backup or a log line, not a guess.
 *
 *  3. **Codes are 6 digits, compared in constant time, and hashed at rest.** Six digits is a
 *     20-bit space, so the security is entirely in the RATE LIMIT and the short expiry, not in
 *     the entropy: `MAX_CODE_ATTEMPTS` and the 10-minute window are load-bearing and are
 *     enforced by the caller (`domain/auth/codes.ts`), never here.
 *
 * Why a code and not a link, again, because it will look like a strange choice to a reviewer who
 * has not read the product docs: the buyer may be behind the same NetFree/Rimon filter as their
 * audience (founder question F5), so a reset LINK on an unwhitelisted domain may simply not
 * load. Every authentication artifact in this system must survive a browser that cannot follow
 * an arbitrary URL. UX §4.9 puts the code in the SUBJECT for the same reason.
 */
import { createHash, randomBytes, randomInt, timingSafeEqual } from 'node:crypto';
import { hash as argonHash, verify as argonVerify } from '@node-rs/argon2';

/**
 * OWASP's argon2id baseline. Memory is in KiB.
 *
 * `algorithm: 2` is `Argon2id`. The library exports an `Algorithm` ambient const enum, which
 * `verbatimModuleSyntax` (tsconfig.base) cannot reference at runtime; the numeric value is part
 * of the library's public API (it is what the enum compiles to) and is asserted by the unit test
 * so a future library change cannot silently downgrade us to argon2i or argon2d.
 */
const ARGON_OPTIONS = {
  algorithm: 2,
  memoryCost: 19_456,
  timeCost: 2,
  parallelism: 1,
} as const;

export const MIN_PASSWORD_LENGTH = 10;

export async function hashPassword(plain: string): Promise<string> {
  if (plain.length < MIN_PASSWORD_LENGTH) {
    throw new Error(`password must be at least ${MIN_PASSWORD_LENGTH} characters`);
  }
  return argonHash(plain, ARGON_OPTIONS);
}

/** `false` for a wrong password AND for an unparseable stored hash. Never throws. */
export async function verifyPassword(plain: string, stored: string): Promise<boolean> {
  try {
    return await argonVerify(stored, plain, ARGON_OPTIONS);
  } catch {
    return false;
  }
}

export const sha256Hex = (value: string): string =>
  createHash('sha256').update(value, 'utf8').digest('hex');

/** The raw cookie value. 128 bits, base64url — never stored anywhere. */
export const mintSessionId = (): string => randomBytes(16).toString('base64url');

/** What goes in the `sessions` primary key: 64 lowercase hex, matching the 0003 CHECK. */
export const sessionKey = (rawSessionId: string): string => sha256Hex(rawSessionId);

export const CODE_LENGTH = 6;
const CODE_PATTERN = /^[0-9]{6}$/;

/**
 * A 6-digit code, uniformly drawn including leading zeros. `randomInt` is the CSPRNG path;
 * `Math.random()` here would be a real defect, not a style point.
 */
export function mintCode(): string {
  return String(randomInt(0, 1_000_000)).padStart(CODE_LENGTH, '0');
}

export const isCodeShaped = (code: string): boolean => CODE_PATTERN.test(code.trim());

/** Hash a code for storage. Same shape as `sessions.id`: 64 lowercase hex. */
export const codeHash = (code: string): string => sha256Hex(code.trim());

/**
 * Constant-time comparison of two hex digests. Both are fixed length, so a length mismatch is a
 * mismatch rather than an early return that leaks a byte of timing.
 */
export function digestsMatch(a: string, b: string): boolean {
  if (a.length !== b.length) return false;
  return timingSafeEqual(Buffer.from(a, 'utf8'), Buffer.from(b, 'utf8'));
}

/**
 * An invitation code: 12 characters, 60 random bits, as `ABCD-EFGH-JKLM`. Longer than a reset code because it lives for days
 * and not for ten minutes. No 0/O, 1/I, so it can be read out over the phone.
 */
const INVITE_ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
export function mintInviteCode(): string {
  const c = Array.from({ length: 12 }, () => INVITE_ALPHABET[randomInt(0, 32)]).join('');
  return `${c.slice(0, 4)}-${c.slice(4, 8)}-${c.slice(8)}`;
}
/** However it was typed: small letters, spaces and dashes do not matter. */
export const normalizeInviteCode = (typed: string): string => typed.toUpperCase().replace(/[^A-Z0-9]/g, '').slice(0, 40);
