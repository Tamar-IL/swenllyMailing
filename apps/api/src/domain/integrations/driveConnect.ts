/**
 * apps/api/src/domain/integrations/driveConnect.ts — the connect/callback/disconnect/status
 * state machine (architecture §1, §2.5). Every route in `http/routes/dashboard.ts`'s Drive
 * section is a thin wrapper around one function here.
 *
 * `state` handling is security review #1/#4/#5 made literal: single-use (a rowcount-guarded
 * UPDATE, never read-then-write), session-bound (`sha256(session cookie)`, recomputed and
 * compared, never trusted from the row alone), and tenant-bound for free (the SELECT that finds
 * the candidate row runs inside `withTenant()`, so another tenant's session cannot even SEE it —
 * "no such flow", never "forbidden").
 */
import { randomBytes, randomUUID } from 'node:crypto';
import type { Db } from '../../db/pool.ts';
import type { Clock } from '../../lib/clock.ts';
import type { Queue } from '../../jobs/queue.ts';
import type { KeyManagementPort } from '../../ports/kms.ts';
import type { OAuthClientPort } from '../../ports/oauth.ts';
import type { DriveQuotaPort } from '../../ports/types.ts';
import { classifyQuotaProbeRefusal, hasQuotaHeadroom, type QuotaProbeRefusalCode } from './driveQuota.ts';
import { DRIVE_FILE_SCOPE, DRIVE_OAUTH_SCOPE } from '../../ports/oauth.ts';
import { derivePkceVerifier, pkceChallengeFor } from '../../lib/pkce.ts';
import { sha256Hex } from '../../lib/secrets.ts';
import { sealSecret } from '../../lib/envelope.ts';
import { insertSecret, REFRESH_TOKEN_PURPOSE } from '../../db/repositories/secrets.ts';
import {
  countDegradedDeliveries, countFilesStillCentral, findAllCustomerDriveAccounts,
  findAnyCustomerDriveAccount, findLatestRowForExternalAccount, insertCustomerDriveAccount, markAccountDegraded, retireCustomerDriveAccount,
  type AccountType, type CustomerDriveAccountRow,
} from '../../db/repositories/storageAccounts.ts';
import type { Tx } from '../../db/pool.ts';
import { isUniqueViolation } from '../../db/pgErrors.ts';
import { audit } from '../audit/log.ts';
import { raiseOperatorAlert } from '../alerts/alerts.ts';
import { GRANT_SHARED_REASON, revokeTokensUnlessShared } from './grantRevocation.ts';

/**
 * RT6-03 (`docs/review/35-red-team-drive-pass2.md`, R15-3 `docs/design/13-…md` Round 15): migration
 * 0211's own name for `storage_accounts_one_tenant_per_google_account` — the ONLY constraint name
 * `handleCallback`'s insert is ever allowed to turn into the "already connected elsewhere" refusal.
 * Never caught on a bare `23505` (CLAUDE.md §3): a different unique-index violation at this same
 * INSERT must keep propagating as the loud, unhandled failure it is, not be silently reinterpreted
 * as "this Google account is already connected".
 */
const ONE_TENANT_PER_GOOGLE_ACCOUNT_CONSTRAINT = 'storage_accounts_one_tenant_per_google_account';

export type DriveConnectDeps = {
  db: Db;
  clock: Clock;
  queue: Queue;
  oauth: OAuthClientPort;
  kms: KeyManagementPort;
  pkceSecret: string;
  stateTtlSeconds: number;
  /** R16-2: the quota probe a same-account reconnect runs when the row it replaces was full. */
  quota: DriveQuotaPort;
  quotaHeadroomBytes: number;
  /** R18-2: window for the `integration.quota_probe_unavailable` alert. */
  alertWindowSeconds: number;
};

export type StartConnectResult = { authorizeUrl: string; expiresAt: Date };

/** §1.2 `POST /connect`. */
export async function startConnect(
  deps: DriveConnectDeps, input: { tenantId: string; userId: string; sessionKey: string },
): Promise<StartConnectResult> {
  const state = randomBytes(32).toString('base64url');
  const stateHash = sha256Hex(state);
  const codeVerifier = derivePkceVerifier(deps.pkceSecret, state);
  const codeChallenge = pkceChallengeFor(codeVerifier);
  const now = deps.clock.now();
  const expiresAt = new Date(now.getTime() + deps.stateTtlSeconds * 1000);

  await deps.db.withTenant(input.tenantId, (tx) => tx.query(
    `INSERT INTO oauth_authorizations (tenant_id, user_id, provider, state_hash, session_key, created_at, expires_at)
     VALUES ($1,$2,'google',$3,$4,$5,$6)`,
    [input.tenantId, input.userId, stateHash, input.sessionKey, now, expiresAt]));

  return { authorizeUrl: deps.oauth.authorizeUrl({ state, codeChallenge }), expiresAt };
}

export type CallbackOutcome =
  | { kind: 'connected'; accountEmail: string | null }
  | { kind: 'access_denied' }
  | { kind: 'scope_refused' }
  | { kind: 'admin_blocked' }
  // RT6-03/R15-3: architecture §1.6's "an account already connected to another tenant" row —
  // previously an unhandled `23505` (a 500), never this outcome.
  | { kind: 'already_connected' }
  | { kind: 'error'; reason: string };

/** Google's documented error code when a Workspace admin has blocked third-party app access. */
const ADMIN_BLOCKED_ERROR = 'admin_policy_enforced';

/**
 * §1.6's refusal paths: destroy what Google just issued, unless a live connection (any tenant)
 * depends on the same Google grant (R16-6 / RT7-04 -- see `grantRevocation.ts`). The tokens were
 * never stored, so "discard" costs nothing; only the `/revoke` is withheld, and the refused
 * tenant's own audit trail says so. `externalAccountId` is `null` when the refusal happened before
 * an identity claim existed -- nothing to compare, so the revoke goes ahead as before.
 */
async function revokeRefusedGrant(
  deps: DriveConnectDeps,
  input: { tenantId: string; externalAccountId: string | null; tokens: (string | null)[] },
): Promise<void> {
  const outcome = await revokeTokensUnlessShared(deps, {
    externalAccountId: input.externalAccountId, excludeStorageAccountId: null, tokens: input.tokens,
  });
  if (outcome === 'discarded') {
    await deps.db.withTenant(input.tenantId, (tx) => audit(tx, {
      tenantId: input.tenantId, action: 'integration.grant_discarded_not_revoked', decision: 'accepted',
      actorType: 'system', detail: { reason: GRANT_SHARED_REASON },
    }));
  }
}

/** §1.2 `GET /callback`. */
export async function handleCallback(
  deps: DriveConnectDeps,
  input: {
    tenantId: string; userId: string; sessionKey: string;
    code: string | null; state: string | null; error: string | null;
  },
): Promise<CallbackOutcome> {
  const at = deps.clock.now();

  if (!input.state) {
    return { kind: 'error', reason: 'missing_state' };
  }
  const stateHash = sha256Hex(input.state);

  // ---- Claim: single-use, session-bound, tenant-bound (security review #1/#4/#5) -------------
  const claimId = await deps.db.withTenant(input.tenantId, async (tx) => {
    const found = await tx.query<{ id: string; expires_at: Date; session_key: string }>(
      `SELECT id, expires_at, session_key FROM oauth_authorizations WHERE state_hash = $1`,
      [stateHash]);
    const candidate = found.rows[0];
    if (!candidate) return null;
    if (candidate.session_key !== input.sessionKey) return null;
    if (candidate.expires_at.getTime() <= at.getTime()) return null;
    const consumed = await tx.query(
      `UPDATE oauth_authorizations SET consumed_at = $2 WHERE id = $1 AND consumed_at IS NULL`,
      [candidate.id, at]);
    return (consumed.rowCount ?? 0) === 1 ? candidate.id : null;
  });

  const finish = (outcome: string) => claimId
    ? deps.db.withTenant(input.tenantId, (tx) => tx.query(
        `UPDATE oauth_authorizations SET outcome = $2 WHERE id = $1`, [claimId, outcome]))
    : Promise.resolve();

  const auditDenied = (reason: string) => deps.db.withTenant(input.tenantId, (tx) => audit(tx, {
    tenantId: input.tenantId, action: 'integration.connect_denied', decision: 'denied', actorType: 'user',
    actorUserId: input.userId, detail: { reason },
  }));

  if (!claimId) {
    // Never distinguishes "no such flow" / "expired" / "replay" / "wrong session" to the caller —
    // all four are the identical honest refusal (security review #1/#5).
    await auditDenied('invalid_state');
    return { kind: 'error', reason: 'invalid_state' };
  }

  if (input.error) {
    const outcome = input.error === 'access_denied' ? 'denied' : 'error';
    await finish(outcome);
    await auditDenied(input.error);
    if (input.error === 'access_denied') return { kind: 'access_denied' };
    if (input.error === ADMIN_BLOCKED_ERROR) return { kind: 'admin_blocked' };
    return { kind: 'error', reason: input.error };
  }

  if (!input.code) {
    await finish('error');
    await auditDenied('missing_code');
    return { kind: 'error', reason: 'missing_code' };
  }

  const codeVerifier = derivePkceVerifier(deps.pkceSecret, input.state);
  let tokenResp;
  try {
    tokenResp = await deps.oauth.exchangeCode({ code: input.code, codeVerifier });
  } catch {
    await finish('error');
    await auditDenied('token_exchange_failed');
    return { kind: 'error', reason: 'token_exchange_failed' };
  }

  const grantedScopes = tokenResp.scope.split(/\s+/).filter(Boolean);
  const hasDriveFile = grantedScopes.includes(DRIVE_FILE_SCOPE);
  const requested = new Set(DRIVE_OAUTH_SCOPE.split(' '));
  const supersetExtra = grantedScopes.filter((s) => !requested.has(s));

  // §1.6: missing refresh_token — refuse, revoke what we received, store nothing.
  if (!tokenResp.refreshToken) {
    await revokeRefusedGrant(deps, {
      tenantId: input.tenantId, externalAccountId: tokenResp.idToken?.sub ?? null, tokens: [tokenResp.accessToken],
    });
    await finish('error');
    await auditDenied('no_refresh_token');
    return { kind: 'error', reason: 'no_refresh_token' };
  }

  // §1.6: granular consent unticked drive.file — refuse, revoke, store nothing.
  if (!hasDriveFile) {
    await revokeRefusedGrant(deps, {
      tenantId: input.tenantId, externalAccountId: tokenResp.idToken?.sub ?? null,
      tokens: [tokenResp.accessToken, tokenResp.refreshToken],
    });
    await finish('scope_refused');
    await deps.db.withTenant(input.tenantId, (tx) => audit(tx, {
      tenantId: input.tenantId, action: 'integration.connect_scope_refused', decision: 'denied',
      actorType: 'user', actorUserId: input.userId, detail: { grantedScopes },
    }));
    return { kind: 'scope_refused' };
  }

  // AppSec M-2 (`docs/review/32-appsec-drive.md`): a missing (or invalid — `decodeIdToken`
  // returns null on a malformed payload or a payload with no `sub`; it THROWS, aborting the
  // exchange earlier via the `catch` above, on an aud/iss mismatch) `id_token` used to fall back
  // to `externalAccountId = randomUUID()`. `storage_accounts_one_tenant_per_google_account`
  // (migration 0211) is keyed on `(provider, external_account_id)`, so a FABRICATED random id can
  // never collide — the exact "one Google account may not back two tenants" control (and the
  // R13-2 Workspace signal) silently never fires, with no audit row, warning, or anomaly. Treat a
  // grant with no usable identity claim as INCOMPLETE and refuse it, mirroring the drive.file
  // scope-refusal path exactly (same revoke-what-we-received, same audit action, same
  // `?drive=scope_refused` redirect) — never invent an account id. This also settles the
  // `sub`/`email`/`hd` "taken unverified" question the report asks about: they are read from
  // `tokenResp.idToken` ONLY here, i.e. only once `oauthClient.ts`'s own `decodeIdToken` has
  // already thrown on a foreign `aud`/`iss` (security review #7) — a token that fails that gate
  // never reaches this line at all, so nothing below is ever "unverified" data. (Its `exp` is not
  // checked and its signature is deliberately not verified — `oauthClient.ts`'s own file header
  // and AppSec finding L-1 document that as an accepted, standard trust-boundary choice for a
  // direct TLS server-to-server call to the token endpoint, not something this fix changes; a
  // future change to that stance belongs in `oauthClient.ts`, outside this fix's file scope.)
  if (!tokenResp.idToken) {
    await revokeRefusedGrant(deps, {
      tenantId: input.tenantId, externalAccountId: null, tokens: [tokenResp.accessToken, tokenResp.refreshToken],
    });
    await finish('scope_refused');
    await deps.db.withTenant(input.tenantId, (tx) => audit(tx, {
      tenantId: input.tenantId, action: 'integration.connect_scope_refused', decision: 'denied',
      actorType: 'user', actorUserId: input.userId,
      detail: { grantedScopes, reason: 'no_id_token' },
    }));
    return { kind: 'scope_refused' };
  }

  // Low finding (`docs/review/33-red-team-drive.md`): `account_email` used to be stored as the
  // empty string when the claim was absent (`accountEmail ?? ''`), producing "Customer Drive ()"
  // and a settings screen with no honest hint of which account is connected. Applies the SAME
  // rule as the id-token check above it: an incomplete identity claim is a refused connection,
  // never a value we papered over.
  if (!tokenResp.idToken.email) {
    await revokeRefusedGrant(deps, {
      tenantId: input.tenantId, externalAccountId: tokenResp.idToken.sub,
      tokens: [tokenResp.accessToken, tokenResp.refreshToken],
    });
    await finish('scope_refused');
    await deps.db.withTenant(input.tenantId, (tx) => audit(tx, {
      tenantId: input.tenantId, action: 'integration.connect_scope_refused', decision: 'denied',
      actorType: 'user', actorUserId: input.userId,
      detail: { grantedScopes, reason: 'no_email_claim' },
    }));
    return { kind: 'scope_refused' };
  }

  // §1.6: superset grant — accept the Drive part, record it, raise an anomaly (not built as a
  // separate table here; the audit row IS the record an operator reviews, per that section's
  // "we want to know before a reviewer tells us").
  const accountEmail = tokenResp.idToken.email;
  const externalAccountId = tokenResp.idToken.sub;
  const accountType: AccountType = tokenResp.idToken.hd ? 'workspace' : 'personal';

  const newAccountId = randomUUID();
  const sealed = await sealSecret(
    deps.kms, { tenantId: input.tenantId, storageAccountId: newAccountId, purpose: REFRESH_TOKEN_PURPOSE },
    tokenResp.refreshToken);

  const previous = await deps.db.withTenant(input.tenantId, (tx) => findAnyCustomerDriveAccount(tx, input.tenantId));

  // R16-2 / RT7-06: a reconnect of the SAME Google account is a swap that would otherwise insert a
  // fresh `active` row with no error -- a third, unlisted clearer of a full-Drive degradation that
  // proved nothing about free space. If the row being replaced carried `storage_quota_exceeded`
  // for this same account, ask Drive with the fresh token: room -> the new row starts `active`;
  // no room, or the probe cannot answer -> it starts `degraded` with the same code and the
  // ORIGINAL `last_error_at` (an unresolved condition keeps its age).
  //
  // R18-2 / RT8-01: the gate is keyed on the GOOGLE ACCOUNT's last known quota state, not on the
  // single newest row: the most recent row this tenant held for this `external_account_id`, in ANY
  // status (retired by a disconnect, revoked by Google, degraded), that carried
  // `storage_quota_exceeded`. (`markAccountRevoked` and `markAccountDegraded` keep that code, so a
  // revoke or a later degradation cannot erase the evidence.) A probe REFUSED FOR SCOPE also leaves
  // the new row degraded -- the safe direction -- and tells the operator once per window, who has the
  // audited manual clearer (`scripts/tenant-settings.ts --clear-drive-degradation`).
  let inheritedDegradation: { errorAt: Date } | null = null;
  let quotaProbeRefusal: QuotaProbeRefusalCode | null = null;
  const lastForAccount = await deps.db.withTenant(
    input.tenantId, (tx) => findLatestRowForExternalAccount(tx, input.tenantId, externalAccountId));
  if (lastForAccount && lastForAccount.lastErrorCode === 'storage_quota_exceeded') {
    let probeError: unknown = null;
    const hasRoom = await deps.quota.getStorageQuota(tokenResp.accessToken)
      .then((q) => hasQuotaHeadroom(q, deps.quotaHeadroomBytes), (err: unknown) => { probeError = err; return false; });
    if (!hasRoom) {
      inheritedDegradation = { errorAt: lastForAccount.lastErrorAt ?? at };
      quotaProbeRefusal = classifyQuotaProbeRefusal(probeError);
    }
  }

  // RT6-03/R15-3 (`docs/review/35-red-team-drive-pass2.md`, `docs/design/13-…md` Round 15):
  // `insertCustomerDriveAccount` can lose the race against
  // `storage_accounts_one_tenant_per_google_account` (migration 0211) — another tenant already
  // holds a live connection to this exact Google account. Caught HERE, on the specific constraint
  // name only (`isUniqueViolation`, never a bare `23505` — a different unique-index violation at
  // this same INSERT must keep propagating as the loud failure it is), so the whole tenant
  // transaction (including the `previous`-account retirement above, if any) rolls back cleanly —
  // nothing is half-applied — and the refusal is handled the ordinary way, outside it.
  let alreadyConnectedElsewhere = false;
  try {
    await deps.db.withTenant(input.tenantId, async (tx) => {
      // §1.6 last row / UX §6.6: connecting a different account is disconnect-then-connect. A5:
      // existing shares from the old account are untouched — only its OWN row is retired, never
      // any file_copies/file_shares row.
      if (previous && previous.status !== 'retired') {
        await retireCustomerDriveAccount(tx, input.tenantId, previous.id, at);
        await audit(tx, {
          tenantId: input.tenantId, action: 'integration.disconnected', decision: 'accepted',
          actorType: 'user', actorUserId: input.userId,
          detail: { storageAccountId: previous.id, reason: 'reconnected_different_account' },
        });
        // RT5-03 (`docs/review/33-red-team-drive.md`): architecture §1.6's own last row says a swap
        // is "disconnect-then-connect... revoked and destroyed by the SAME path as §2.5" — this
        // used to do only the retire+audit half. Without this, the old account's refresh token
        // stayed sealed in the vault and live at Google forever, with no product surface that could
        // ever reach it again (`#disconnect` resolves only the newest row). Same job, same
        // idempotency key shape as `#disconnect` below.
        await deps.queue.enqueue(tx, {
          kind: 'revoke_storage_credential',
          tenantId: input.tenantId,
          payload: { storageAccountId: previous.id },
          idempotencyKey: `revoke_storage_credential:${previous.id}`,
        });
      }

      // Every idToken.email is present by this point (refused above otherwise) — never the empty
      // string this column used to fall back to.
      await insertCustomerDriveAccount(tx, {
        id: newAccountId, tenantId: input.tenantId, externalAccountId, accountEmail,
        grantedScopes, accountType, connectedBy: input.userId, connectedAt: at,
      });
      if (inheritedDegradation) {
        await markAccountDegraded(tx, input.tenantId, newAccountId, 'storage_quota_exceeded', inheritedDegradation.errorAt);
        if (quotaProbeRefusal !== null) {
          await raiseOperatorAlert(tx, deps.queue, {
            // No `dedupeScope`: per (class, tenant, window), so repeated reconnect clicks cannot page twice.
            class: 'integration.quota_probe_unavailable', tenantId: input.tenantId,
            subject: `the Drive quota probe was refused (${quotaProbeRefusal}, account ${newAccountId}); use the manual clearer after checking the Drive`,
            detail: { storageAccountId: newAccountId, source: 'reconnect', code: quotaProbeRefusal },
          }, at, deps.alertWindowSeconds);
        }
      }

      // R13-1/§3.1: connecting sets the tenant's PREFERENCE — the fallback rule (§3.4) still
      // carries a dead/absent connection to the central lane, this column only says which account
      // the lane resolver PREFERS when the customer's own connection is healthy.
      await tx.query(`UPDATE tenants SET file_storage = 'customer_drive' WHERE id = $1`, [input.tenantId]);

      await audit(tx, {
        tenantId: input.tenantId, action: 'integration.connected', decision: 'accepted',
        actorType: 'user', actorUserId: input.userId,
        detail: {
          storageAccountId: newAccountId, accountEmail, grantedScopes,
          ...(supersetExtra.length > 0 ? { supersetScopes: supersetExtra } : {}),
        },
      });
    });
  } catch (err) {
    if (!isUniqueViolation(err, ONE_TENANT_PER_GOOGLE_ACCOUNT_CONSTRAINT)) throw err;
    alreadyConnectedElsewhere = true;
  }

  if (alreadyConnectedElsewhere) {
    // Same shape as the OTHER refusal paths above: best-effort revoke the grant Google just
    // issued (RT6-03's own "secondary consequence" — without this, Swenlly is left holding a
    // consented grant on the customer's Google account that lives on neither side of the
    // product), finish the state row, and audit — WITH NO OTHER TENANT'S ID IN THE ROW: this
    // tenant was refused because SOME other tenant already holds the account, not which one, and
    // the row belongs to the refused tenant's own audit trail only.
    // R16-6: ALWAYS the discard branch in practice -- the constraint that fired IS "a live row
    // holds this Google account" -- but it goes through the same check so the rule has one path.
    await revokeRefusedGrant(deps, {
      tenantId: input.tenantId, externalAccountId, tokens: [tokenResp.accessToken, tokenResp.refreshToken],
    });
    await finish('already_connected');
    await auditDenied('already_connected_elsewhere');
    return { kind: 'already_connected' };
  }

  // The vault write is a SEPARATE transaction on a SEPARATE pool (§2.3) — see this module's own
  // header on why a network-crossing secrets write is never nested inside the tenant transaction
  // above. A failure here leaves a storage_accounts row with no vault entry; the resolver's own
  // `CredentialRevokedError` on a missing secret (`driveCredentials.ts#refreshCustomer`) is the
  // honest, immediate symptom, and it now marks the row `revoked` itself rather than leaving a
  // silently-broken `active` row behind (documented residual, not a silent success — see the
  // backend report for this build).
  await deps.db.withSecrets((tx) => insertSecret(tx, {
    storageAccountId: newAccountId, tenantId: input.tenantId, kekId: sealed.kekId,
    wrappedDek: sealed.wrappedDek, dekWrapNonce: sealed.dekWrapNonce, ciphertext: sealed.ciphertext,
    nonce: sealed.nonce, aad: sealed.aad, createdAt: at,
  }));

  await finish('connected');
  return { kind: 'connected', accountEmail };
}

export type DisconnectResult = { ok: true } | { ok: false; reason: 'not_connected' };

/**
 * §2.5 step 1 + §1.2 `POST /disconnect`. Row `retired` immediately; the job does the network part.
 *
 * RT5-03 (`docs/review/33-red-team-drive.md`): resolves EVERY `customer_drive` row for this
 * tenant, not only the newest — a disconnect is the moment a customer explicitly asks us to make
 * sure nothing of theirs is still held, so it is also the natural place to sweep up any
 * SUPERSEDED row a prior swap or a double-submitted connect might have left behind with a live
 * vault secret and no other surface that could ever reach it again.
 */
export async function disconnect(
  deps: DriveConnectDeps, input: { tenantId: string; actorUserId: string },
): Promise<DisconnectResult> {
  const at = deps.clock.now();
  const accounts = await deps.db.withTenant(input.tenantId, (tx) => findAllCustomerDriveAccounts(tx, input.tenantId));
  const live = accounts.find((a) => a.status !== 'retired');
  if (!live) return { ok: false, reason: 'not_connected' };

  await deps.db.withTenant(input.tenantId, async (tx) => {
    await retireCustomerDriveAccount(tx, input.tenantId, live.id, at);
    await tx.query(`UPDATE tenants SET file_storage = 'central' WHERE id = $1`, [input.tenantId]);
    await audit(tx, {
      tenantId: input.tenantId, action: 'integration.disconnected', decision: 'accepted',
      actorType: 'user', actorUserId: input.actorUserId,
      detail: { storageAccountId: live.id, reason: 'owner_requested' },
    });
    // Every row, not only `live`: `revokeStorageCredentialHandler` is already idempotent (a
    // missing vault row is a silent no-op — see its own header), so re-enqueuing for an
    // already-clean superseded row costs nothing and closes the gap RT5-03 found.
    for (const acct of accounts) {
      await deps.queue.enqueue(tx, {
        kind: 'revoke_storage_credential',
        tenantId: input.tenantId,
        payload: { storageAccountId: acct.id },
        idempotencyKey: `revoke_storage_credential:${acct.id}`,
      });
    }
  });
  return { ok: true };
}

export type DriveStatusView = {
  connected: boolean;
  accountEmail: string | null;
  accountType: AccountType | null;
  status: CustomerDriveAccountRow['status'] | null;
  connectedAt: string | null;
  lastErrorCode: string | null;
  filesStillCentral: number;
  degradedDeliveries7d: number;
};

/** §1.2 `GET /api/integrations/drive`. Never returns a token, a Drive object id, or a
 *  `credential_ref` — every field here is either display-only or a typed error code. */
export async function readStatus(tx: Tx, tenantId: string, now: Date): Promise<DriveStatusView> {
  const account = await findAnyCustomerDriveAccount(tx, tenantId);
  const since = new Date(now.getTime() - 7 * 24 * 60 * 60 * 1000);
  return {
    // L1 (`docs/review/33-red-team-drive.md`): `connected: true` used to mean "anything but
    // retired" — including `revoked`, which is a lie by omission this field's own consumers
    // cannot see through without also reading `status`. `active` is the only status a NEW share
    // can actually be granted on (`findCustomerDriveAccount`'s own predicate); `status` (below)
    // still carries the nuance for `degraded` so the UI can render that state distinctly.
    connected: account !== null && account.status === 'active',
    accountEmail: account?.accountEmail ?? null,
    accountType: account?.accountType ?? null,
    status: account?.status ?? null,
    connectedAt: account?.connectedAt?.toISOString() ?? null,
    lastErrorCode: account?.lastErrorCode ?? null,
    filesStillCentral: await countFilesStillCentral(tx, tenantId),
    degradedDeliveries7d: await countDegradedDeliveries(tx, tenantId, since),
  };
}
