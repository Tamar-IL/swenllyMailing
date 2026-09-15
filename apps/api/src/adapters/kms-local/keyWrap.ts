/**
 * apps/api/src/adapters/kms-local/keyWrap.ts — the `local` KeyManagementPort (architecture §2.2).
 *
 * KEK = `TOKEN_KEK`, 32 raw bytes carried as base64 by the host's secret manager — `config.ts`
 * refuses to boot with `GOOGLE_CONNECT_ENABLED=true` and a missing or wrong-length key, so by the
 * time this adapter is constructed the key is guaranteed present and exactly 32 bytes. AES-256-GCM
 * with a FRESH 12-byte nonce per wrap; the authenticated `context` is serialized deterministically
 * (sorted keys, so caller field order never matters) and fed as GCM's Additional Authenticated
 * Data — the same context `lib/envelope.ts` binds the DEK itself with, one layer up.
 *
 * `kekId` is a fixed version label: this adapter understands exactly one KEK at a time (the one
 * `TOKEN_KEK` currently holds), and `unwrapDek` refuses any other label outright rather than
 * silently trying the current key against a row that says it was sealed by a different one — a
 * future multi-KEK/rotation adapter is additive, not a change to this file's contract.
 */
import { createCipheriv, createDecipheriv, randomBytes } from 'node:crypto';
import type { KeyManagementPort, SealedDek } from '../../ports/kms.ts';

export const LOCAL_KEK_ID = 'local:v1';
const NONCE_BYTES = 12;
const AUTH_TAG_BYTES = 16;

/** Deterministic AAD from an authenticated-context record: sorted `k=v` lines, joined by `\n`. */
function serializeContext(context: Record<string, string>): Buffer {
  const lines = Object.keys(context).sort().map((k) => `${k}=${context[k]}`);
  return Buffer.from(lines.join('\n'), 'utf8');
}

export function createLocalKms(kekBase64: string): KeyManagementPort {
  const kek = Buffer.from(kekBase64, 'base64');
  if (kek.length !== 32) {
    throw new Error(`createLocalKms: TOKEN_KEK must decode to exactly 32 bytes, got ${kek.length}`);
  }

  return {
    provider: 'local',

    async wrapDek(dek, context) {
      const nonce = randomBytes(NONCE_BYTES);
      const cipher = createCipheriv('aes-256-gcm', kek, nonce);
      cipher.setAAD(serializeContext(context));
      const ciphertext = Buffer.concat([cipher.update(dek), cipher.final()]);
      const wrapped = Buffer.concat([ciphertext, cipher.getAuthTag()]);
      return { kekId: LOCAL_KEK_ID, wrapped, nonce };
    },

    async unwrapDek(sealed: SealedDek, context) {
      if (sealed.kekId !== LOCAL_KEK_ID) {
        throw new Error(`createLocalKms: unknown kek_id "${sealed.kekId}" (this process holds ${LOCAL_KEK_ID})`);
      }
      if (!sealed.nonce) throw new Error('createLocalKms: a local-sealed DEK must carry its wrap nonce');
      if (sealed.wrapped.length < AUTH_TAG_BYTES) throw new Error('createLocalKms: wrapped DEK too short');

      const ciphertext = sealed.wrapped.subarray(0, sealed.wrapped.length - AUTH_TAG_BYTES);
      const authTag = sealed.wrapped.subarray(sealed.wrapped.length - AUTH_TAG_BYTES);
      const decipher = createDecipheriv('aes-256-gcm', kek, sealed.nonce);
      decipher.setAAD(serializeContext(context));
      decipher.setAuthTag(authTag);
      // A tampered ciphertext, a wrong nonce, or (the property security review #12 exists to
      // prove) a MISMATCHED context all fail HERE, as an authentication error — never as a
      // successful decrypt of garbage.
      return Buffer.concat([decipher.update(ciphertext), decipher.final()]);
    },
  };
}
