/**
 * apps/api/src/domain/apikeys/service.ts — the keys another program uses to reach one account.
 *
 * WHAT A KEY IS NOT. It is not a person. It carries no session, opens no dashboard route, and can only prepare: nothing under
 * `/api/v1` sends, schedules, activates, approves or lifts a suppression. The owner commits, in the dashboard.
 *
 * IT DIES WITH ITS OWNER. A key acts for the owner who made it. When that person is no longer an active owner of the account
 * the key stops working at once; nobody has to remember to revoke it.
 */
import { randomBytes } from 'node:crypto';
import type { Tx } from '../../db/pool.ts';
import { AppError } from '../../lib/errors.ts';
import { digestsMatch, sha256Hex } from '../../lib/secrets.ts';
import { audit } from '../audit/log.ts';

export const SCOPES = ['read', 'subscribers', 'drafts'] as const;
export type Scope = (typeof SCOPES)[number];
export const MAX_LIVE_KEYS = 10;
export const KEY_NAME_MAX = 60;
export const EXPIRY_DAYS = [30, 90, 365] as const;
const DAY = 86_400_000;
/** The last-used time is a hint for the owner, not a log: one write a minute at most. */
const USED_EVERY_MS = 60_000;

export class ApiKeyError extends AppError {
  readonly status: number;
  constructor(status: number, code: string, detail: Record<string, unknown> = {}) { super(code, code, detail); this.status = status; }
}

export type ApiKeyState = 'active' | 'expired' | 'revoked' | 'owner_gone';
export type ApiKeyView = {
  id: string; name: string; hint: string; scopes: Scope[]; state: ApiKeyState;
  createdAt: string; createdBy: string | null; expiresAt: string | null; lastUsedAt: string | null; revokedAt: string | null;
};

const ALPHABET = 'abcdefghijklmnopqrstuvwxyz234567';
const KEY = /^swk_([a-z2-7]{16})_([A-Za-z0-9_-]{43})$/;
const mintPublicId = (): string => [...randomBytes(16)].map((b) => ALPHABET[b % 32]).join('');
/** Enough to recognise a key by, and nothing that helps to use it. */
const hintOf = (publicId: string): string => `swk_${publicId.slice(0, 6)}…`;

type Row = {
  id: string; name: string; public_id: string; scopes: Scope[]; created_at: Date; created_by: string | null; owner_ok: boolean;
  expires_at: Date | null; last_used_at: Date | null; revoked_at: Date | null;
};
const COLUMNS = `k.id, k.name, k.public_id, k.scopes, k.created_at, k.expires_at, k.last_used_at, k.revoked_at,
  coalesce(u.display_name, u.email::text) AS created_by, (coalesce(u.status::text, '') = 'active' AND coalesce(m.role::text, '') = 'owner') AS owner_ok`;
const FROM = `api_keys k LEFT JOIN users u ON u.id = k.created_by_user_id
  LEFT JOIN tenant_members m ON m.tenant_id = k.tenant_id AND m.user_id = k.created_by_user_id`;

const toView = (r: Row, now: Date): ApiKeyView => ({
  id: r.id, name: r.name, hint: hintOf(r.public_id), scopes: SCOPES.filter((s) => r.scopes.includes(s)),
  state: r.revoked_at ? 'revoked' : r.expires_at && r.expires_at <= now ? 'expired' : r.owner_ok ? 'active' : 'owner_gone',
  createdAt: r.created_at.toISOString(), createdBy: r.created_by, expiresAt: r.expires_at?.toISOString() ?? null,
  lastUsedAt: r.last_used_at?.toISOString() ?? null, revokedAt: r.revoked_at?.toISOString() ?? null,
});

/** Every key that can still work, then the last ones that cannot. */
export async function listApiKeys(tx: Tx, tenantId: string, now: Date): Promise<ApiKeyView[]> {
  const r = await tx.query<Row>(
    `SELECT ${COLUMNS} FROM ${FROM} WHERE k.tenant_id = $1
      ORDER BY (k.revoked_at IS NULL AND (k.expires_at IS NULL OR k.expires_at > $2)) DESC, k.created_at DESC, k.id DESC LIMIT 50`, [tenantId, now]);
  return r.rows.map((x) => toView(x, now));
}

export function readScopes(raw: unknown): Scope[] {
  if (!Array.isArray(raw) || raw.length === 0 || !raw.every((s): s is Scope => SCOPES.includes(s as Scope))) throw new ApiKeyError(400, 'scopes_invalid');
  // A key that writes can also read: every write answers with the thing it wrote.
  return SCOPES.filter((s) => s === 'read' || raw.includes(s));
}

const cleanName = (raw: unknown): string => {
  const name = typeof raw === 'string' ? raw.normalize('NFC').replace(/[\p{Cc}\p{Cf}\u2028\u2029]/gu, ' ').replace(/\s+/g, ' ').trim() : '';
  if (name === '') throw new ApiKeyError(400, 'name_required');
  if (name.length > KEY_NAME_MAX) throw new ApiKeyError(400, 'name_too_long', { max: KEY_NAME_MAX });
  return name;
};

/** The only moment the whole key exists on our side. It is returned once and never written anywhere. */
export async function createApiKey(
  tx: Tx, input: { tenantId: string; userId: string; name: unknown; scopes: unknown; expiresInDays: unknown; at: Date },
): Promise<{ key: ApiKeyView; secret: string }> {
  const name = cleanName(input.name), scopes = readScopes(input.scopes);
  const days = input.expiresInDays ?? null;
  if (days !== null && !(EXPIRY_DAYS as readonly unknown[]).includes(days)) throw new ApiKeyError(400, 'expiry_invalid');
  await tx.query(`SELECT pg_advisory_xact_lock(hashtext($1))`, [`api_keys:${input.tenantId}`]);
  const live = await tx.query<{ n: string }>(
    `SELECT count(*)::text AS n FROM api_keys WHERE tenant_id = $1 AND revoked_at IS NULL AND (expires_at IS NULL OR expires_at > $2)`, [input.tenantId, input.at]);
  if (Number(live.rows[0]!.n) >= MAX_LIVE_KEYS) throw new ApiKeyError(409, 'key_limit', { max: MAX_LIVE_KEYS });
  const publicId = mintPublicId(), secretPart = randomBytes(32).toString('base64url');
  const r = await tx.query<{ id: string }>(
    `INSERT INTO api_keys (tenant_id, created_by_user_id, name, public_id, secret_hash, scopes, created_at, expires_at)
     VALUES ($1,$2,$3,$4,$5,$6,$7,$8) RETURNING id`,
    [input.tenantId, input.userId, name, publicId, sha256Hex(secretPart), scopes, input.at,
     days === null ? null : new Date(input.at.getTime() + Number(days) * DAY)]);
  const id = r.rows[0]!.id;
  await audit(tx, { tenantId: input.tenantId, action: 'api_key.created', decision: 'granted', actorType: 'user', actorUserId: input.userId,
    subjectType: 'api_key', subjectId: id, at: input.at, detail: { name, scopes, expiresInDays: days } });
  const view = await tx.query<Row>(`SELECT ${COLUMNS} FROM ${FROM} WHERE k.tenant_id = $1 AND k.id = $2`, [input.tenantId, id]);
  return { key: toView(view.rows[0]!, input.at), secret: `swk_${publicId}_${secretPart}` };
}

/** Takes effect on the next request: the key is read from the database every time, never cached. */
export async function revokeApiKey(tx: Tx, input: { tenantId: string; userId: string; id: string; at: Date }): Promise<boolean> {
  const r = await tx.query<{ name: string }>(
    `UPDATE api_keys SET revoked_at = $3, revoked_by_user_id = $4 WHERE tenant_id = $1 AND id = $2 AND revoked_at IS NULL RETURNING name`,
    [input.tenantId, input.id, input.at, input.userId]);
  if (r.rows[0]) {
    await audit(tx, { tenantId: input.tenantId, action: 'api_key.revoked', decision: 'accepted', actorType: 'user', actorUserId: input.userId,
      subjectType: 'api_key', subjectId: input.id, at: input.at, detail: { name: r.rows[0].name } });
    return true;
  }
  return ((await tx.query(`SELECT 1 FROM api_keys WHERE tenant_id = $1 AND id = $2`, [input.tenantId, input.id])).rowCount ?? 0) > 0;
}

export type KeyPrincipal = { keyId: string; tenantId: string; userId: string; userEmail: string; scopes: readonly Scope[] };
export type KeyCheck = { ok: true; principal: KeyPrincipal } | { ok: false; code: 'key_invalid' | 'key_revoked' | 'key_expired' | 'account_inactive' };

/**
 * `tx` is the pre-tenant role: the key is what names the tenant. The reason a key failed is told only to a caller who proved
 * the secret; a wrong secret and an unknown id are one answer. `leaving`: the request takes one person off the list, which a
 * business may do in every standing.
 */
export async function checkApiKey(tx: Tx, presented: string, now: Date, leaving = false): Promise<KeyCheck> {
  const m = KEY.exec(presented);
  if (!m) return { ok: false, code: 'key_invalid' };
  const r = await tx.query<{
    id: string; tenant_id: string; user_id: string; email: string; secret_hash: string; scopes: Scope[];
    expires_at: Date | null; revoked_at: Date | null; last_used_at: Date | null; tenant_status: string; user_status: string; role: string | null;
  }>(
    `SELECT k.id, k.tenant_id, k.created_by_user_id AS user_id, u.email::text AS email, k.secret_hash, k.scopes, k.expires_at, k.revoked_at, k.last_used_at,
            t.status::text AS tenant_status, u.status::text AS user_status, tm.role::text AS role
       FROM api_keys k JOIN tenants t ON t.id = k.tenant_id JOIN users u ON u.id = k.created_by_user_id
       LEFT JOIN tenant_members tm ON tm.tenant_id = k.tenant_id AND tm.user_id = k.created_by_user_id
      WHERE k.public_id = $1`, [m[1]]);
  const row = r.rows[0];
  // The hash is computed and compared whether or not the row exists.
  const same = digestsMatch(sha256Hex(m[2]!), row?.secret_hash ?? '0'.repeat(64));
  if (!row || !same) return { ok: false, code: 'key_invalid' };
  if (row.revoked_at) return { ok: false, code: 'key_revoked' };
  if (row.expires_at && row.expires_at <= now) return { ok: false, code: 'key_expired' };
  if ((row.tenant_status !== 'active' && !leaving) || row.user_status !== 'active' || row.role !== 'owner') return { ok: false, code: 'account_inactive' };
  if (!row.last_used_at || now.getTime() - row.last_used_at.getTime() >= USED_EVERY_MS) {
    await tx.query(`UPDATE api_keys SET last_used_at = $2 WHERE id = $1`, [row.id, now]);
  }
  return { ok: true, principal: { keyId: row.id, tenantId: row.tenant_id, userId: row.user_id, userEmail: row.email, scopes: row.scopes } };
}
