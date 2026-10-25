/**
 * apps/api/src/lib/ids.ts — identifier and token minting.
 *
 * The token grammar is fixed by the schema, not by convention: `file_request_tokens.token`,
 * `subscribers.confirm_token` and `subscribers.unsubscribe_token` all carry
 * `CHECK (... ~ '^[a-z2-7]{26}$')`. 26 base32 characters is 130 bits of entropy, of which we
 * draw 128 from `crypto.randomBytes` — unguessable is the whole security property of a
 * `+file-<token>@` address (PRD §5 Flow C: "the file identity is the TOKEN").
 */
import { randomBytes, createHash } from 'node:crypto';

/** RFC 4648 base32 lowercase, minus 0/1/8/9 — matches the schema's `[a-z2-7]` class. */
const ALPHABET = 'abcdefghijklmnopqrstuvwxyz234567';
export const TOKEN_LENGTH = 26;
export const TOKEN_PATTERN = /^[a-z2-7]{26}$/;

export type RandomSource = (n: number) => Buffer;

/** 26 chars of base32 == 130 bits of address space; 128 bits of it are random. */
export function mintToken(random: RandomSource = randomBytes): string {
  const bytes = random(TOKEN_LENGTH);
  let out = '';
  for (let i = 0; i < TOKEN_LENGTH; i++) out += ALPHABET[bytes[i]! % 32];
  return out;
}

export const isToken = (s: string): boolean => TOKEN_PATTERN.test(s);

/** A correlation id for one request or one job run. Not secret; only needs to be unique. */
export function correlationId(random: RandomSource = randomBytes): string {
  return random(9).toString('base64url');
}

/**
 * A stable, non-reversible handle for an email address. Used as a rate-gate scope key
 * (architecture §6.3 `sender:<sha256(addr)>`) and as the only form of an address that is
 * allowed into a log line (§1 "logs must not become a second, unretained copy of the PII").
 */
export function hashEmail(address: string): string {
  return createHash('sha256').update(address.trim().toLowerCase(), 'utf8').digest('hex');
}
