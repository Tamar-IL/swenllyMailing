/**
 * apps/api/src/lib/envelope.ts — envelope encryption over a `KeyManagementPort` (architecture
 * §2.2). The ONLY module in this codebase that ever holds a refresh token as plaintext.
 *
 * A fresh 256-bit DEK is generated per WRITE (never reused across rows or across a rotation),
 * encrypted with AES-256-GCM, and the DEK itself is sealed by the KMS port. The AAD/context is
 *
 *   swenlly:v1:<tenantId>:<storageAccountId>:<purpose>
 *
 * bound BOTH to the DEK-wrap (via the KMS port's authenticated context) and to the token
 * ciphertext itself (via GCM's own AAD) — so a `storage_account_secrets` row copied onto a
 * different account or a different tenant fails to decrypt cryptographically, not because a
 * WHERE clause remembered to check (security review #12, the composite-FK instinct applied to
 * crypto rather than to a foreign key).
 */
import { createCipheriv, createDecipheriv, randomBytes } from 'node:crypto';
import type { KeyManagementPort } from '../ports/kms.ts';

const DEK_BYTES = 32;
const NONCE_BYTES = 12;
const AUTH_TAG_BYTES = 16;

export function envelopeAad(tenantId: string, storageAccountId: string, purpose: string): string {
  return `swenlly:v1:${tenantId}:${storageAccountId}:${purpose}`;
}

export type SealedSecret = {
  kekId: string;
  wrappedDek: Buffer;
  dekWrapNonce: Buffer | null;
  ciphertext: Buffer;
  nonce: Buffer;
  aad: string;
};

export type EnvelopeContext = { tenantId: string; storageAccountId: string; purpose: string };

/** Encrypt `plaintext` under a fresh DEK, and seal that DEK with `kms`. */
export async function sealSecret(
  kms: KeyManagementPort, ctx: EnvelopeContext, plaintext: string,
): Promise<SealedSecret> {
  const aad = envelopeAad(ctx.tenantId, ctx.storageAccountId, ctx.purpose);
  const dek = randomBytes(DEK_BYTES);
  const nonce = randomBytes(NONCE_BYTES);

  const cipher = createCipheriv('aes-256-gcm', dek, nonce);
  cipher.setAAD(Buffer.from(aad, 'utf8'));
  const enc = Buffer.concat([cipher.update(plaintext, 'utf8'), cipher.final()]);
  const ciphertext = Buffer.concat([enc, cipher.getAuthTag()]);

  const sealed = await kms.wrapDek(dek, { tenantId: ctx.tenantId, storageAccountId: ctx.storageAccountId, purpose: ctx.purpose });
  dek.fill(0); // best-effort scrub — V8 may already have copied it, but costs nothing to try.

  return { kekId: sealed.kekId, wrappedDek: sealed.wrapped, dekWrapNonce: sealed.nonce, ciphertext, nonce, aad };
}

/** The row shape `openSecret` needs — a subset of `storage_account_secrets`. */
export type SealedSecretRow = {
  kekId: string; wrappedDek: Buffer; dekWrapNonce: Buffer | null; ciphertext: Buffer; nonce: Buffer; aad: string;
};

/**
 * Reverse `sealSecret`. `ctx` must match what the row was sealed under EXACTLY — a mismatched
 * tenant/account/purpose (whether from a bug, a relocated row, or an attack) fails the GCM auth
 * tag check inside `kms.unwrapDek` or the token decrypt below, never silently returns garbage.
 */
export async function openSecret(
  kms: KeyManagementPort, ctx: EnvelopeContext, row: SealedSecretRow,
): Promise<string> {
  const expectedAad = envelopeAad(ctx.tenantId, ctx.storageAccountId, ctx.purpose);
  if (row.aad !== expectedAad) {
    // Fail before even asking the KMS to unwrap: a row whose OWN recorded AAD does not match the
    // context we are opening it under has already told us it is the wrong row.
    throw new Error('openSecret: AAD mismatch — this row was not sealed for the given context');
  }
  const dek = await kms.unwrapDek(
    { kekId: row.kekId, wrapped: row.wrappedDek, nonce: row.dekWrapNonce },
    { tenantId: ctx.tenantId, storageAccountId: ctx.storageAccountId, purpose: ctx.purpose },
  );

  if (row.ciphertext.length < AUTH_TAG_BYTES) throw new Error('openSecret: ciphertext too short');
  const enc = row.ciphertext.subarray(0, row.ciphertext.length - AUTH_TAG_BYTES);
  const authTag = row.ciphertext.subarray(row.ciphertext.length - AUTH_TAG_BYTES);

  const decipher = createDecipheriv('aes-256-gcm', dek, row.nonce);
  decipher.setAAD(Buffer.from(expectedAad, 'utf8'));
  decipher.setAuthTag(authTag);
  try {
    const out = Buffer.concat([decipher.update(enc), decipher.final()]);
    return out.toString('utf8');
  } finally {
    dek.fill(0);
  }
}
