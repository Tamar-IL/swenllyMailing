/**
 * apps/api/src/lib/contactHmac.ts — keyed hash of a contact address (FT-2 R5/R6).
 *
 * The re-invite tombstone (`contact_attempts`) and the platform block list store ONLY an HMAC of
 * the normalised address: the table survives the subscriber's purge, so it must not hold the
 * address itself. HMAC-SHA256 under a key that lives in app config, never in the database.
 *
 * Rotation: a write always uses the CURRENT key; every lookup tries EVERY configured key, so a
 * rotated-out key still finds the rows it wrote. `keyIdsInUse` is compared with the keyring at
 * boot — a database that references a key id the config no longer has fails closed.
 */
import { createHmac } from 'node:crypto';

export type ContactHmacRing = {
  readonly keys: Readonly<Record<string, string>>;   // keyId -> base64
  readonly currentKeyId: string;
};

export type ContactHmac = { readonly keyId: string; readonly hmac: Buffer };

export function normaliseAddressForHmac(address: string): string {
  return address.trim().toLowerCase();
}

function digest(keyB64: string, address: string): Buffer {
  return createHmac('sha256', Buffer.from(keyB64, 'base64')).update(normaliseAddressForHmac(address), 'utf8').digest();
}

export function hmacCurrent(ring: ContactHmacRing, address: string): ContactHmac {
  const key = ring.keys[ring.currentKeyId];
  if (key === undefined) throw new Error(`contact HMAC current key '${ring.currentKeyId}' is not configured`);
  return { keyId: ring.currentKeyId, hmac: digest(key, address) };
}

/** One digest per configured key — what every lookup must query, so rotation never un-blocks anyone. */
export function hmacAll(ring: ContactHmacRing, address: string): ContactHmac[] {
  return Object.entries(ring.keys).map(([keyId, key]) => ({ keyId, hmac: digest(key, address) }));
}

/** Boot interlock: every key id the database has used must still be in the keyring. */
export function missingKeyIds(ring: ContactHmacRing, inUse: readonly string[]): string[] {
  return inUse.filter((id) => !(id in ring.keys));
}

/**
 * A Postgres `bytea[]` LITERAL for `$n::bytea[]`. node-postgres does not serialise an array of
 * Buffers into a bytea[] reliably (it produced "number of array dimensions" errors), so the array is
 * sent as text: each element is `"\\x<hex>"` (the backslash is doubled inside the array literal).
 */
export function byteaArrayLiteral(values: readonly Buffer[]): string {
  return `{${values.map((v) => `"\\\\x${v.toString('hex')}"`).join(',')}}`;
}
