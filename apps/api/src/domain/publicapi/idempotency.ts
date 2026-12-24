/**
 * apps/api/src/domain/publicapi/idempotency.ts — a write that is sent twice happens once.
 *
 * The record is inserted FIRST, in the transaction of the write. A second identical request waits on that row until the first
 * one ends: it then finds the finished answer, or, if the first was rolled back, no row, and does the work itself.
 */
import type { Tx } from '../../db/pool.ts';
import { sha256Hex } from '../../lib/secrets.ts';

export const IDEMPOTENCY_KEY = /^[\x21-\x7e]{1,100}$/;
export const IDEMPOTENCY_HOURS = 24;

export const requestHash = (method: string, path: string, body: string): string => sha256Hex(`${method}\n${path}\n${body}`);

export type Claim = { kind: 'first' } | { kind: 'replay'; status: number; response: unknown } | { kind: 'mismatch' };
type Key = { tenantId: string; keyId: string; idemKey: string };

export async function claimIdempotency(tx: Tx, k: Key & { hash: string; at: Date }): Promise<Claim> {
  // An old answer is not an answer: past its day the same key starts afresh, whether or not the sweep has run.
  await tx.query(`DELETE FROM api_idempotency WHERE tenant_id = $1 AND api_key_id = $2 AND idem_key = $3 AND created_at <= $4`,
    [k.tenantId, k.keyId, k.idemKey, new Date(k.at.getTime() - IDEMPOTENCY_HOURS * 3_600_000)]);
  const ins = await tx.query(
    `INSERT INTO api_idempotency (tenant_id, api_key_id, idem_key, request_hash, created_at) VALUES ($1,$2,$3,$4,$5) ON CONFLICT DO NOTHING`,
    [k.tenantId, k.keyId, k.idemKey, k.hash, k.at]);
  if ((ins.rowCount ?? 0) > 0) return { kind: 'first' };
  const r = await tx.query<{ request_hash: string; status: number; response: unknown }>(
    `SELECT request_hash, status, response FROM api_idempotency WHERE tenant_id = $1 AND api_key_id = $2 AND idem_key = $3`, [k.tenantId, k.keyId, k.idemKey]);
  const row = r.rows[0];
  if (!row || row.request_hash !== k.hash) return { kind: 'mismatch' };
  return { kind: 'replay', status: row.status, response: row.response };
}

/** A success is remembered. A refusal is not: the caller may fix the cause and send the same thing again. */
export async function settleIdempotency(tx: Tx, k: Key, status: number, response: unknown): Promise<void> {
  if (status >= 400) await tx.query(`DELETE FROM api_idempotency WHERE tenant_id = $1 AND api_key_id = $2 AND idem_key = $3`, [k.tenantId, k.keyId, k.idemKey]);
  else await tx.query(`UPDATE api_idempotency SET status = $4, response = $5::jsonb WHERE tenant_id = $1 AND api_key_id = $2 AND idem_key = $3`,
    [k.tenantId, k.keyId, k.idemKey, status, JSON.stringify(response)]);
}
