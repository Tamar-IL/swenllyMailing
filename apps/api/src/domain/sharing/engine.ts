/**
 * apps/api/src/domain/sharing/engine.ts — THE SHARING ENGINE (architecture §4, PRD §8,
 * AC-F5 / AC-F6).
 *
 * The one genuinely novel mechanism in the product. Google's per-file direct-share ceiling is an
 * **undocumented, velocity-based anti-abuse trigger** (`docs/lessons.md`, 2026-09-07, backend
 * spike: "~350 is not a number"), so the engine does not count to a threshold and stop. It:
 *
 *   - reacts to the provider's `ShareQuotaExceededError` **error class**, which the adapter
 *     raises from reason codes — never from a share count we tallied ourselves;
 *   - treats `soft_threshold` as HEADROOM, not a ceiling: the engine is correct with it set to
 *     `Infinity`, and the test suite proves both paths;
 *   - serialises rotation per `(tenant, file)` with a TRANSACTION-scoped advisory lock, so there
 *     is no leak path on crash (unlike session-scoped `pg_advisory_lock`);
 *   - is idempotent in three independent layers, all of them in the DATABASE (`repositories/
 *     sharing.ts` header). If every line below were wrong, the schema would still refuse a
 *     second ACTIVE copy.
 *
 * TWO STATED TRADEOFFS, both from architecture §4.2:
 *
 *   1. **Rotation holds the advisory lock across one provider round-trip** (`copy`). Holding a
 *      lock across I/O is normally a smell; the alternative — optimistic rotation — permits
 *      double-provisioning under exactly the burst the mechanism exists to survive. Accepted,
 *      bounded by `lock_timeout`, blast radius one file for one tenant. The FAST PATH, >99% of
 *      calls, holds no lock at all.
 *   2. **Retire is not revoke** (decision A5). A retired copy takes no NEW shares; every viewer
 *      who already has it keeps working. Revoking would strip access from everyone who already
 *      received the file and contradict AC-F5's promise.
 *
 * WHAT A CALLER SEES: an outcome object, never a provider error. `paced` is not a failure — it
 * is the engine telling the job layer to come back later (`jobs.run_after`).
 */
import type { Db, Tx } from '../../db/pool.ts';
import type { Clock } from '../../lib/clock.ts';
import type { Queue } from '../../jobs/queue.ts';
import type { PrivateSharePort, BlobStorePort, ExternalRef } from '../../ports/types.ts';
import type { Logger } from '../../lib/logger.ts';
import {
  AuthError, CredentialRevokedError, NotFoundError, PermanentError, ProviderError, RateLimitedError,
  ShareQuotaExceededError, StorageExhaustedError, isProviderError, type ProviderErrorCode,
} from '../../lib/errors.ts';
import {
  bumpShareCount, claimCopyIntent, claimShare, completeCopyIntent, completeShare, countRecentShares,
  dropShare, failCopyIntent, findActiveCopy, findLiveShareForFile, findShare, insertActiveCopy,
  retireCopy, type FileCopyRow,
} from '../../db/repositories/sharing.ts';
import {
  classifyStorageAccount, markAccountDegraded, markAccountWriteSucceeded,
} from '../../db/repositories/storageAccounts.ts';
import { resolvePrivateShareAccount, type AccountChoice } from '../delivery/storageAccount.ts';
import { audit } from '../audit/log.ts';
import { raiseOperatorAlert } from '../alerts/alerts.ts';
import { DRIVE_REFUSAL_THRESHOLD, DRIVE_REFUSAL_WINDOW_MS } from './refusalSignal.ts';
import type { FileRecord } from '../delivery/lane.ts';

/**
 * Rotation transaction guards (§4.2). A stuck provider call must not wedge a file forever, and
 * a lock we cannot get in 15 s means someone else is already rotating — which is the case the
 * caller retries into, not an error.
 */
const LOCK_TIMEOUT_MS = 15_000;
const STATEMENT_TIMEOUT_MS = 30_000;

/** Bounded so a pathological provider cannot spin the fast path forever. */
const MAX_ATTEMPTS = 8;

export type SharingConfig = {
  /** HEADROOM, never a ceiling. `Infinity` is a legal and correct value (§4.2). */
  softThreshold: number;
  /** Grants per copy per minute. A burst against a FRESH copy is spread, not blasted. */
  pacePerMinute: number;
};

export type SharingDeps = {
  db: Db;
  clock: Clock;
  privateShare: PrivateSharePort;
  blobStore: BlobStorePort;
  config: SharingConfig;
  /**
   * RT5-06 (`docs/review/33-red-team-drive.md`): §3.4's operator-alert signal
   * (`integration.drive_unavailable`) is raised from inside the rotation transaction, through the
   * SAME chokepoint every other alert in this codebase uses — which needs a `Queue` and a dedupe
   * window the engine did not previously carry.
   */
  queue: Queue;
  alertWindowSeconds: number;
  /** R16-10: where a zero-row (illegal-source-state) status write is reported. */
  logger?: Logger;
};

export type GrantOutcome =
  | {
      kind: 'granted' | 'already_granted';
      copyId: string;
      externalId: string;
      permissionId: string;
      openUrl: string;
      /** How many rotations this call triggered. 0 on the fast path, which is >99% of calls. */
      rotations: number;
      /** Drive connection tier (architecture §3.3): which STORE actually served this grant —
       *  read from the copy's own account row, never re-derived from the tenant's preference
       *  (a preference and where a pre-existing copy actually lives can differ, A5/§4). */
      storageKind: 'customer_drive' | 'central';
      /** Set only when the tenant PREFERS customer_drive but this grant landed centrally (§3.4). */
      degradedFrom?: 'customer_drive';
      /** UX §5.2's `{ownerDriveEmail}` — set only when `storageKind === 'customer_drive'`. */
      ownerDriveEmail?: string;
    }
  | { kind: 'paced'; retryAfterMs: number; copyId: string }
  | { kind: 'no_storage_account' }
  /** R18-1 / RT8-02: Google refused to share with THIS recipient (a per-recipient 403). The
   *  account is untouched; the request row carries `recipient_refused_at`. */
  | { kind: 'recipient_refused' };

/**
 * R18-1 / RT8-02, narrowed by R19-2 / RT9-02: the ONLY 403 reasons on `permissions.create` that are
 * account- or file-level and CANNOT depend on who the recipient is (Drive API v3 error reasons,
 * https://developers.google.com/drive/api/guides/handle-errors). Each was re-checked against that
 * question:
 *   - `insufficientFilePermissions`  the CALLER (the owner's own account) may not share this file; the
 *       recipient is not an input to that decision.
 *   - `teamDrivesSharingRestrictionNotAllowed`  the shared drive's own sharing restriction. Account/
 *       drive-level by Google's definition. Residual, stated plainly: a drive restricted to its own
 *       domain refuses only recipients outside it, so on that configuration the reason is recipient-
 *       dependent in effect; it is kept because it is the one unambiguous "this drive cannot share"
 *       token, the damage is bounded (the daily check clears `sharing_forbidden`), and the R19-1
 *       tripwire covers the rest. Revisit with the L3 captures (runbook §2a).
 * REMOVED (R19-2): `domainPolicy` (under a Workspace allowlist it fires for a recipient OUTSIDE the
 * allowed domains while allowed recipients are served) and `cannotShareTeamDriveWithNonGoogleAccounts`
 * (fires for a non-Google recipient of a shared-drive item). Both depend on a property the requester
 * chooses; they are per-recipient and count toward the R19-1 threshold like any other refusal.
 * Anything else -- generic `forbidden`, `shareInNotPermitted`, an empty reason -- is per-recipient and
 * NEVER changes account state. Do NOT add generic `forbidden` here.
 */
export const ACCOUNT_LEVEL_SHARING_REASONS: ReadonlySet<string> = new Set([
  'teamDrivesSharingRestrictionNotAllowed', 'insufficientFilePermissions',
]);

function sharingReasons(err: ProviderError): string[] {
  const r = err.detail['reasons'];
  return Array.isArray(r) ? r.filter((x): x is string => typeof x === 'string') : [];
}

/** A 403 on the share call that is not a rate limit (those are `RateLimitedError`/
 *  `ShareQuotaExceededError`, classified earlier) and carries no account-level reason. */
function isPerRecipientRefusal(err: unknown): err is AuthError {
  return err instanceof AuthError && err.detail['status'] === 403
    && !sharingReasons(err).some((r) => ACCOUNT_LEVEL_SHARING_REASONS.has(r));
}

/** Classify an already-resolved copy's account for the outcome (§3.3) — used on every return
 *  path (fast and slow) so "which store" is always read from the copy that actually served the
 *  grant, never assumed from the tenant's preference alone. */
async function outcomeStorageInfo(
  deps: SharingDeps, tenantId: string, storageAccountId: string, fileStorage: 'central' | 'customer_drive',
): Promise<{ storageKind: 'customer_drive' | 'central'; degradedFrom?: 'customer_drive'; ownerDriveEmail?: string }> {
  const classified = await deps.db.withTenant(tenantId, (tx) => classifyStorageAccount(tx, storageAccountId));
  return {
    storageKind: classified.kind,
    ...(fileStorage === 'customer_drive' && classified.kind === 'central' ? { degradedFrom: 'customer_drive' as const } : {}),
    ...(classified.kind === 'customer_drive' && classified.accountEmail ? { ownerDriveEmail: classified.accountEmail } : {}),
  };
}

/**
 * Grant `requesterEmail` a viewer seat on `file`'s active copy, rotating the copy if the provider
 * refuses. Returns a working share or an honest reason — never a raw provider error, which is
 * exactly what AC-F5 means by "no request fails with a raw quota error".
 */
export async function grantShare(
  deps: SharingDeps,
  input: {
    tenantId: string; file: FileRecord; requesterEmail: string; fileRequestId?: string | null;
    /** Drive connection tier (architecture §3.1). Absent (every pre-tier call site — the canary,
     *  and any test that does not care) defaults to 'central', the pre-existing behaviour. */
    fileStorage?: 'central' | 'customer_drive';
  },
): Promise<GrantOutcome> {
  const { db, clock } = deps;
  const { tenantId, file } = input;
  const fileStorage = input.fileStorage ?? 'central';
  const email = input.requesterEmail.trim().toLowerCase();
  let rotations = 0;
  // R16-9: customer-account recovery rotations done in THIS call (see the grant-path catch below).
  let customerRecoveries = 0;

  for (let attempt = 0; attempt < MAX_ATTEMPTS; attempt++) {
    // ---- FAST PATH: no advisory lock. Idempotent by unique index, not by serialisation. ------
    const existing = await db.withTenant(tenantId, (tx) => findLiveShareForFile(tx, tenantId, file.id, email));
    if (existing?.providerPermissionId && existing.openUrl) {
      // A5 in action: this may be a share on a RETIRED copy, and it still works. Re-granting on
      // the new copy would burn a seat on the fresh object for someone who can already open it.
      const copy = await db.withTenant(tenantId, async (tx) => (await tx.query<{ external_id: string | null; storage_account_id: string }>(
        `SELECT external_id, storage_account_id FROM file_copies WHERE tenant_id=$1 AND id=$2`, [tenantId, existing.copyId])).rows[0]);
      const info = copy ? await outcomeStorageInfo(deps, tenantId, copy.storage_account_id, fileStorage) : { storageKind: 'central' as const };
      return {
        kind: 'already_granted', copyId: existing.copyId, externalId: copy?.external_id ?? '',
        permissionId: existing.providerPermissionId, openUrl: existing.openUrl, rotations, ...info,
      };
    }

    let active = await db.withTenant(tenantId, (tx) => findActiveCopy(tx, tenantId, file.id));
    if (!active) {
      const provisioned = await rotate(deps, { tenantId, file, fromCopyId: null, reason: 'first_copy', fileStorage });
      if (provisioned === 'no_storage_account') return { kind: 'no_storage_account' };
      continue;
    }

    // architecture §3.4, and §4's "lazy re-homing" (never force-migrate a WORKING copy just
    // because a more-preferred account exists — only when the account it actually lives on has
    // stopped being usable).
    //
    // RT5-01 (`docs/review/33-red-team-drive.md`, the shared root of RT5-01/03): this used to run
    // ONLY when `fileStorage === 'customer_drive'` — but `disconnect` is the one event that flips
    // the tenant's preference to `central` in the SAME breath as retiring the account, so from the
    // instant of a disconnect every copy already living in the ex-customer's Drive was permanently
    // EXEMPT from the one check that exists to move it off an unusable account. The check now
    // reads the copy's OWN account — its `kind`, not the tenant's current preference — so a
    // disconnect (or a revoke) closes this the moment the very next grant is attempted, matching
    // architecture §2.5 step 1's "from this instant nothing selects the account" for every copy,
    // not only ones the tenant still prefers. A `central`-kind copy's account is unaffected by
    // this tier's status machine at all (it never becomes `retired`/`revoked` through this path),
    // so the extra classify+branch is a no-op there — cheap (a single indexed point lookup), and
    // paid by every tenant so the check cannot be silently bypassed by a preference change again.
    const currentAccount = await db.withTenant(tenantId, (tx) => classifyStorageAccount(tx, active!.storageAccountId));
    if (currentAccount.kind === 'customer_drive'
        && currentAccount.status !== 'active' && currentAccount.status !== 'degraded') {
      rotations += (await rotate(deps, {
        tenantId, file, fromCopyId: active.id, reason: 'account_migration', fileStorage,
      })) === 'rotated' ? 1 : 0;
      continue;
    }

    // §4.2 pacing. Checked BEFORE the provisional row so a paced request leaves no trace to
    // clean up, and applied to every copy — a fresh one is simply the case that matters.
    const paced = await checkPace(deps, tenantId, active.id);
    if (paced !== null) return { kind: 'paced', retryAfterMs: paced, copyId: active.id };

    const provisional = await db.withTenant(tenantId, (tx) => claimShare(tx, {
      tenantId, fileId: file.id, copyId: active!.id, recipientEmail: email,
      fileRequestId: input.fileRequestId ?? null, at: clock.now(),
    }));

    if (!provisional) {
      // The unique index says a row already exists for (copy, recipient). Either a concurrent
      // caller is mid-grant or a previous attempt completed between our two reads; re-read it.
      const row = await db.withTenant(tenantId, (tx) => findShare(tx, tenantId, active!.id, email));
      if (row?.providerPermissionId && row.openUrl) {
        const info = await outcomeStorageInfo(deps, tenantId, active.storageAccountId, fileStorage);
        return {
          kind: 'already_granted', copyId: active.id, externalId: active.externalId ?? '',
          permissionId: row.providerPermissionId, openUrl: row.openUrl, rotations, ...info,
        };
      }
      // A provisional row someone else owns. Yield and re-read rather than racing them.
      await clock.sleep(20);
      continue;
    }

    // Pre-emptive rotation WITH HEADROOM. `Infinity` disables this branch entirely and the
    // reactive branch below still carries the whole mechanism — that is the point of §4.2.
    const threshold = active.softThreshold ?? deps.config.softThreshold;
    if (Number.isFinite(threshold) && active.shareCount >= threshold) {
      await db.withTenant(tenantId, (tx) => dropShare(tx, tenantId, provisional.id));
      rotations += (await rotate(deps, { tenantId, file, fromCopyId: active.id, reason: 'quota', fileStorage })) === 'rotated' ? 1 : 0;
      continue;
    }

    const ref: ExternalRef = { storageAccountId: active.storageAccountId, externalId: active.externalId! };
    try {
      const grant = await deps.privateShare.addViewer(ref, email);
      await db.withTenant(tenantId, async (tx) => {
        await completeShare(tx, { tenantId, shareId: provisional.id, permissionId: grant.permissionId, openUrl: grant.openUrl });
        await bumpShareCount(tx, tenantId, active!.id);
        // R16-1 / RT7-01: deliberately NO `markAccountWriteSucceeded` here. `addViewer` is
        // `permissions.create`: it adds a reader to an object that already exists, writes zero
        // bytes, and a FULL Drive accepts it -- treating it as proof of free space let the first
        // new requester of an old file clear a `storage_quota_exceeded` degradation. Only a call
        // that consumed storage (`rotateLocked`'s upload/copy) or the quota probe may clear it.
      });
      const info = await outcomeStorageInfo(deps, tenantId, active.storageAccountId, fileStorage);
      return {
        kind: 'granted', copyId: active.id, externalId: active.externalId!,
        permissionId: grant.permissionId, openUrl: grant.openUrl, rotations, ...info,
      };
    } catch (err) {
      // The provisional row must go whatever happened: leaving it would make the unique index
      // claim this address holds a share it does not have, and the retry would return it.
      await db.withTenant(tenantId, (tx) => dropShare(tx, tenantId, provisional.id));

      if (err instanceof ShareQuotaExceededError) {
        // ---- THE REACTIVE BRANCH. This, not the threshold, is the mechanism. ----
        rotations += (await rotate(deps, { tenantId, file, fromCopyId: active.id, reason: 'quota', fileStorage })) === 'rotated' ? 1 : 0;
        continue;
      }

      // RT5-02/04/05 (`docs/review/33-red-team-drive.md`), architecture §2.5's "one error, one
      // outcome" table — scoped to a `customer_drive` account (`currentAccount`, read a few lines
      // above this try): the object vanished (`NotFoundError`), the credential died
      // (`CredentialRevokedError` — already marked `revoked` and stripped of its secret by
      // `driveCredentials.ts` before this line ever runs), the Drive is full
      // (`StorageExhaustedError`), or an ordinary auth blip that is not the definitive
      // `invalid_grant` signal (`AuthError`) — every one of these is recoverable from OUR OWN
      // canonical bytes in the blob store, which `rotate`'s `account_migration` reason already
      // knows how to reach: `copyOrReupload` re-uploads to the SAME account when it is still the
      // right one (the `NotFoundError` case) and `resolvePrivateShareAccount` excludes an account
      // this call (or `rotate`'s own catch, below) just marked unusable, landing on the central
      // fallback automatically. A central-kind account keeps its pre-existing behaviour (rethrow)
      // — wiring a central degrade/alert path is out of this fix's scope (see the backend report).
      // R18-1 / RT8-02: a per-recipient refusal is a per-recipient outcome, on EVERY account kind.
      // It is recorded on the request, never degrades the account and never pages the operator.
      if (isPerRecipientRefusal(err)) {
        await recordRecipientRefused(deps, tenantId, input.fileRequestId ?? null, active.storageAccountId);
        // R19-1: refusals of several unrelated recipients are an account signal (never a degradation).
        if (currentAccount.kind === 'customer_drive') await raiseRepeatedRefusalSignal(deps, tenantId, active.storageAccountId);
        return { kind: 'recipient_refused' };
      }
      if (currentAccount.kind === 'customer_drive' && (
        err instanceof NotFoundError || err instanceof CredentialRevokedError
        || err instanceof StorageExhaustedError || err instanceof AuthError
      )) {
        // R16-9 / QA4-02: the decision is made HERE, at the `addViewer` call, not only inside
        // `rotate`'s catch (which only sees upload/copy failures). Before this, a persistent 403
        // on `permissions.create` re-routed to `rotate`, which resolved the SAME still-`active`
        // account, re-uploaded the bytes (which succeeded), failed the grant again, and looped:
        // 96 x 20 MB observed. A non-retryable `AuthError`/`StorageExhaustedError` now degrades the
        // account first (so `resolvePrivateShareAccount` falls back to the central account in the
        // same request); a 403 that is neither a rate limit nor a share-velocity limit is the
        // `sharing_forbidden` code. `NotFoundError` (the owner deleted the object) is the one
        // case that re-uploads to the SAME account, and at most ONCE per call: a second failure
        // of any kind degrades it too. `copy_intents` still guards the upload itself
        // (`rotateLocked` reuses a `done` intent), so a retried job never provisions twice.
        // Only an account-level reason reaches here (per-recipient 403s returned above).
        const degradeCode = err instanceof AuthError && err.detail['status'] === 403 ? 'sharing_forbidden' : null;
        if (err instanceof AuthError || err instanceof StorageExhaustedError || customerRecoveries >= 1) {
          await recordAccountDegradation(deps, tenantId, active.storageAccountId, err as ProviderError, degradeCode)
            .catch(() => { /* never mask the real flow */ });
        }
        customerRecoveries += 1;
        rotations += (await rotate(deps, {
          tenantId, file, fromCopyId: active.id, reason: 'account_migration', fileStorage,
        })) === 'rotated' ? 1 : 0;
        continue;
      }

      // RT6-04/R15-4 (`docs/review/35-red-team-drive-pass2.md`, `docs/design/13-…md` Round 15):
      // the platform's OWN account has no "fall back to what" story (F10 is still open on whether
      // the requester ALSO gets an honest refusal) — but silence in every direction is the one
      // outcome this codebase says it will never produce. Someone is told: an operator alert, then
      // a `PermanentError` carrying only the typed code and status. R16-5: the job layer still
      // RETRIES it with backoff (`queue.fail` ignores the class) -- deliberately, a central Drive
      // failure usually clears and the held deliveries then go out -- and the operator is told
      // ONCE, by the alert above (`alerted: true` suppresses the worker's generic alert).
      if (currentAccount.kind === 'central' && (err instanceof StorageExhaustedError || err instanceof AuthError)) {
        throw centralFailure(err, await raiseCentralDriveAlert(deps, tenantId, active.storageAccountId, err));
      }

      // RateLimited and Transient are the job layer's business: rethrow so the worker applies the
      // provider's own retryAfter or an exponential backoff (§4.2), rather than burning attempts
      // in a tight loop here.
      throw err;
    }
  }

  throw new RateLimitedError('swenlly-sharing', 30_000, {
    reason: 'grant_attempts_exhausted', fileId: file.id,
  });
}

type RotateResult = 'rotated' | 'someone_else_rotated' | 'reused_intent' | 'no_storage_account';

/**
 * ROTATE — serialised and idempotent (§4.2). Everything below runs in ONE transaction holding
 * `pg_advisory_xact_lock(hashtextextended('swenlly.share:'||file_id, 0))`. `file_id` is a uuid
 * that is already tenant-scoped, so the key is per-(tenant, file) by construction.
 */
async function rotate(
  deps: SharingDeps,
  input: {
    tenantId: string; file: FileRecord; fromCopyId: string | null; reason: 'first_copy' | 'quota' | 'account_migration';
    fileStorage: 'central' | 'customer_drive';
  },
): Promise<RotateResult> {
  const { db } = deps;
  const { tenantId, file } = input;

  // architecture §3.1: the ONLY place that provisions calls the ONLY new decision.
  const choice = await db.withTenant(tenantId, (tx) => resolvePrivateShareAccount(tx, tenantId, input.fileStorage));
  if (!choice) return 'no_storage_account';

  try {
    return await rotateLocked(deps, input, choice);
  } catch (err) {
    // The rotation transaction ROLLED BACK, taking the intent row with it — which is correct
    // (nothing was provisioned, so a retry should start clean). But a rotation that keeps failing
    // must be VISIBLE, or a file quietly stops delivering and nobody knows why. So the failure is
    // recorded in its OWN transaction, where the rollback cannot erase it. A later successful
    // rotation finds this row in state `failed`, which is not `done`, and provisions normally.
    await recordRotationFailure(deps, input, err).catch(() => { /* never mask the real error */ });

    // RT5-05/QA3-02, RT5-06 (`docs/review/33-red-team-drive.md`, `docs/review/34-qa-drive.md`):
    // §2.5's detection table, for the account this attempt actually targeted (`choice`, still in
    // scope from the resolve above) — scoped to `customer_drive`, same reasoning as the grant-path
    // catch above. `markAccountDegraded` (implemented since architecture §2.1, never called
    // before this fix — RT5-06/QA3-02's "implemented, not wired") is what makes the NEXT call to
    // `resolvePrivateShareAccount` exclude this account and land on the fallback: `degraded` is
    // just as invisible to `findCustomerDriveAccount`'s `status='active'` predicate as `revoked`
    // is. `CredentialRevokedError` is deliberately excluded here — it already marked the account
    // `revoked` (`driveCredentials.ts`), and an `AuthError` must never be silently upgraded to a
    // revocation the OTHER way either (never re-degrade what is already correctly revoked).
    if (choice.kind === 'customer_drive'
        && (err instanceof StorageExhaustedError || err instanceof AuthError)) {
      await recordAccountDegradation(deps, input.tenantId, choice.account.id, err)
        .catch(() => { /* never mask the real error the caller/job layer needs to see */ });
    }

    // RT6-04/R15-4 (`docs/review/35-red-team-drive-pass2.md`, `docs/design/13-…md` Round 15):
    // the CENTRAL account's sibling branch — see the identical block in `grantShare`'s catch
    // above for the full reasoning. This is the path a brand-new tenant's very FIRST file (reason
    // `first_copy`, no existing active copy to have hit the grant-path catch instead) actually
    // takes, and it used to rethrow `err` completely unremarked: no alert, no degrade (correctly
    // — the central account has no fallback of its own to degrade INTO), and a `StorageExhausted`/
    // `AuthError` that is `retryable: false` but not a `PermanentError`, so even
    // `jobs/worker.ts`'s own `provider.permanent_error` alert never fired either. Nobody was told,
    // in either direction.
    if (choice.kind === 'central' && (err instanceof StorageExhaustedError || err instanceof AuthError)) {
      throw centralFailure(err, await raiseCentralDriveAlert(deps, input.tenantId, choice.account.id, err));
    }
    throw err;
  }
}

/**
 * R16-4 / RT7-03: the ONLY way a central provider failure leaves this module. The message and
 * detail are built from typed fields (`code`, HTTP `status`, the call name) -- never from
 * `err.message` or `err.detail.text`, which is Google's own response body and can echo an
 * untrusted requester address. `alerted` (R18-3 / H13) is the RAISE RESULT: true only when the
 * alert was raised or already stood for this (account, code, window); false when the raise itself
 * failed, so the worker's generic `provider.permanent_error` alert still fires.
 */
function centralFailure(err: ProviderError, alerted: boolean): PermanentError {
  const status = typeof err.detail['status'] === 'number' ? err.detail['status'] : null;
  const what = typeof err.detail['what'] === 'string' ? err.detail['what'] : null;
  return new PermanentError(
    err.provider, `${err.provider} central account unavailable (${err.code}${status ? `, HTTP ${status}` : ''})`,
    { originalCode: err.code, ...(what ? { what } : {}), ...(status ? { status } : {}) },
    { code: err.code as ProviderErrorCode, status, alerted });
}

/**
 * R15-4 / R16-5: the platform's central Drive account is the fallback for EVERY tenant, including
 * every tenant that never connected a Drive at all -- there is nowhere further to fall back TO, so
 * a failure here must produce a SIGNAL, never a silent retry loop. Raised through the same
 * `raiseOperatorAlert` chokepoint every other alert uses.
 *
 * ONE ALERT PER (ACCOUNT, WINDOW), NOT PER TENANT (R16-5, red-team observation O-2: three tenants
 * on one failed account raised six alerts in one window). `tenantId` is still the REQUESTING
 * tenant, because `jobs`'s `WITH CHECK (tenant_id = app_current_tenant())` means `swenlly_app`
 * cannot insert a platform-scoped row (R15-4a, unchanged); what changed is the DEDUPE KEY:
 * `dedupeScope: account:<id>:<code>` replaces the tenant slot in `alertWindowKey`, so the second tenant to
 * trip the same account in the same window is a no-op. The account id in `detail` keeps the alert
 * legible as a platform condition.
 */
async function raiseCentralDriveAlert(
  deps: SharingDeps, tenantId: string, storageAccountId: string, err: ProviderError,
): Promise<boolean> {
  // R18-3 / RT8-03: the dedupe key is (class, account, ERROR CODE, window). Without the code, one
  // failure kind's page took the window's slot and a different, real failure of the same account
  // (a full central Drive vs an auth failure: different operator actions) raised nothing.
  try {
    await deps.db.withTenant(tenantId, (tx) => raiseOperatorAlert(tx, deps.queue, {
      class: 'integration.central_drive_unavailable',
      tenantId,
      dedupeScope: `account:${storageAccountId}:${err.code}`,
      subject: `the platform's central Drive account (${storageAccountId}) is unavailable`,
      detail: { storageAccountId, errorCode: err.code },
    }, deps.clock.now(), deps.alertWindowSeconds));
    // `raised: false` is "deduped": the window's alert for this (account, code) already stands,
    // which is still "somebody was told".
    return true;
  } catch {
    // Never mask the real error the caller/job layer needs to see; but nobody was told, so say so.
    return false;
  }
}

/** R18-1: stamp the request row (injected clock, never SQL `now()`). Best-effort: the refusal outcome stands even if this write fails.
 *  R19-1: also the account that refused, so the tripwire counts per account. */
async function recordRecipientRefused(
  deps: SharingDeps, tenantId: string, fileRequestId: string | null, storageAccountId: string,
): Promise<void> {
  deps.logger?.warn({ fileRequestId }, 'sharing.recipient_refused');
  if (!fileRequestId) return;
  await deps.db.withTenant(tenantId, (tx) => tx.query(
    `UPDATE file_requests SET recipient_refused_at = $3, recipient_refused_account_id = $4 WHERE tenant_id=$1 AND id=$2`,
    [tenantId, fileRequestId, deps.clock.now(), storageAccountId])).catch(() => { /* never mask the outcome */ });
}

/**
 * R19-1 / RT9-01: when this customer account has refused >= DRIVE_REFUSAL_THRESHOLD DISTINCT
 * recipients inside DRIVE_REFUSAL_WINDOW_MS (the injected clock, the same one `recipient_refused_at`
 * was stamped from: One clock), raise `integration.drive_sharing_refusals` once per (account, alert
 * window). The payload is `{ count }` only: never an address. Best-effort; the refusal outcome stands.
 */
async function raiseRepeatedRefusalSignal(deps: SharingDeps, tenantId: string, storageAccountId: string): Promise<void> {
  try {
    const now = deps.clock.now();
    const since = new Date(now.getTime() - DRIVE_REFUSAL_WINDOW_MS);
    await deps.db.withTenant(tenantId, async (tx) => {
      const r = await tx.query<{ n: string }>(
        `SELECT count(DISTINCT requester_email)::text AS n FROM file_requests
          WHERE tenant_id=$1 AND recipient_refused_account_id=$2
            AND recipient_refused_at >= $3 AND recipient_refused_at <= $4`,
        [tenantId, storageAccountId, since, now]);
      const count = Number(r.rows[0]?.n ?? 0);
      if (count < DRIVE_REFUSAL_THRESHOLD) return;
      await raiseOperatorAlert(tx, deps.queue, {
        class: 'integration.drive_sharing_refusals',
        tenantId,
        dedupeScope: `account:${storageAccountId}`,
        subject: `a customer Drive (${storageAccountId}) refused ${count} distinct recipients in 24 h`,
        detail: { count },
      }, now, deps.alertWindowSeconds);
    });
  } catch (err) {
    deps.logger?.warn({ code: (err as { code?: string }).code ?? 'unknown' }, 'sharing.refusal_signal_failed');
  }
}

/**
 * RT5-05/QA3-02, RT5-06: mark a `customer_drive` account `degraded` with the error's own typed
 * code (never a raw provider body — architecture §2.1's `last_error_code` rule) and write the
 * `integration.drive_degraded` audit row architecture §2.4 mechanism 4 names — the STATE-CHANGE
 * signal ("we just detected this account went bad"), distinct from the DELIVERY signal
 * (`integration.drive_unavailable`, raised in `rotateLocked` below whenever a delivery actually
 * falls back, whether or not this function is what caused it).
 *
 * RT6-05 (`docs/review/35-red-team-drive-pass2.md`, R15-5): the audit `detail` used to carry
 * `err.message` alongside the typed code — harmless for `StorageExhaustedError` (a fixed string
 * it builds itself), NOT harmless for `AuthError`, whose message is `${what}: ${text}` where
 * `text` is Google's own response body concatenated, and `permissions.create`'s `emailAddress` is
 * an UNTRUSTED inbound requester address the provider could in principle echo back. The typed
 * code IS the record (this comment's own first line, and architecture §2.1's `last_error_code`
 * rule); the HTTP status (when the error carries one, in `err.detail.status` —
 * `adapters/gdrive/privateShare.ts#fail` puts it there for exactly this) is the only other field
 * that belongs here. Provider prose stays in `ProviderError.detail` for logs — it is never
 * re-serialised into a tenant's audit trail.
 */
async function recordAccountDegradation(
  deps: SharingDeps, tenantId: string, storageAccountId: string, err: ProviderError,
  codeOverride: string | null = null,
): Promise<void> {
  const at = deps.clock.now();
  const errorCode = codeOverride ?? err.code;
  const providerStatus = err.detail['status'];
  await deps.db.withTenant(tenantId, async (tx) => {
    const changed = await markAccountDegraded(tx, tenantId, storageAccountId, errorCode, at);
    // R16-10 / QA4-06: the account was no longer `active`/`degraded` (a disconnect or revocation
    // landed while this call was in flight). The write changed nothing; say so and record nothing
    // that would claim a degradation that did not happen.
    if (!changed) {
      deps.logger?.warn({ storageAccountId, errorCode: err.code }, 'storage_account.degrade_skipped_illegal_source_state');
      return;
    }
    await audit(tx, {
      tenantId, action: 'integration.drive_degraded', decision: 'accepted', actorType: 'system',
      subjectType: 'storage_account', subjectId: storageAccountId,
      detail: {
        storageAccountId, errorCode,
        ...(typeof providerStatus === 'number' || typeof providerStatus === 'string'
          ? { status: providerStatus } : {}),
      },
    });
  });
}

async function rotateLocked(
  deps: SharingDeps,
  input: {
    tenantId: string; file: FileRecord; fromCopyId: string | null; reason: 'first_copy' | 'quota' | 'account_migration';
    fileStorage: 'central' | 'customer_drive';
  },
  choice: AccountChoice,
): Promise<RotateResult> {
  const { db } = deps;
  const { tenantId, file } = input;
  const account = choice.account;

  return db.withTenant(tenantId, async (tx) => {
    await tx.query(`SET LOCAL lock_timeout = ${LOCK_TIMEOUT_MS}`);
    await tx.query(`SET LOCAL statement_timeout = ${STATEMENT_TIMEOUT_MS}`);
    await tx.query(
      `SELECT pg_advisory_xact_lock(hashtextextended('swenlly.share:' || $1::text, 0))`, [file.id]);

    // (a) Someone else already rotated while we waited for the lock. The fast path retries.
    const current = await findActiveCopy(tx, tenantId, file.id);
    if (input.fromCopyId !== null && (!current || current.id !== input.fromCopyId)) {
      return 'someone_else_rotated';
    }
    if (input.fromCopyId === null && current) return 'someone_else_rotated';

    // (b) Claim or re-find the intent. THE idempotency key: a retried job reuses its copy.
    const intent = await claimCopyIntent(tx, {
      tenantId, fileId: file.id, fromCopyId: input.fromCopyId, reason: input.reason,
    });
    if (intent.state === 'done') return 'reused_intent';

    // (c) Provision. One provider round-trip under the lock — the stated tradeoff.
    // The whole transaction rolls back if this throws — including the intent row — so a failed
    // provision leaves no half-state behind. `rotate` records the failure separately.
    const newRef: ExternalRef = current?.externalId
      ? await copyOrReupload(deps, current, file, account.id, account.rootFolderId)
      : await uploadFromBlob(deps, file, account.id, account.rootFolderId);

    // The ONE byte-writing clearer call site (R16-1): `files.create`/`files.copy` just succeeded
    // against this account. `resolvePrivateShareAccount` only hands `rotate` an `active` account,
    // so for a `degraded` one the quota probe (`customerCredentialCheck`) is the reachable clearer;
    // see the closed list in `db/repositories/storageAccounts.ts`.
    if (choice.kind === 'customer_drive') {
      if (!(await markAccountWriteSucceeded(tx, tenantId, account.id, deps.clock.now()))) {
        deps.logger?.warn({ storageAccountId: account.id }, 'storage_account.write_succeeded_skipped_illegal_source_state');
      }
    }

    // (d) The atomic swap. The partial unique index makes two ACTIVE copies impossible, so this
    // pair either both happens or the INSERT raises 23505 and the whole transaction rolls back.
    if (current) await retireCopy(tx, tenantId, current.id);
    const fresh = await insertActiveCopy(tx, {
      tenantId, fileId: file.id, storageAccountId: newRef.storageAccountId,
      externalId: newRef.externalId, softThreshold: current?.softThreshold ?? null,
    });
    await completeCopyIntent(tx, tenantId, intent.id, fresh.id);

    // AC-F7: the rotation is itself a decision, and it is what the dashboard's `עותק N` note
    // (UX §2.7) is read from. Audited inside the rotation transaction, so a row can never
    // record a swap that rolled back.
    const ordinal = await copyOrdinal(tx, tenantId, file.id, fresh.id);
    await audit(tx, {
      tenantId, action: 'file_copy.rotated', decision: 'accepted', actorType: 'system',
      fileId: file.id, subjectType: 'file_copy', subjectId: fresh.id,
      detail: {
        reason: input.reason, fromCopyId: current?.id ?? null,
        retiredShareCount: current?.shareCount ?? 0, copyOrdinal: ordinal,
        // A5, recorded so nobody has to infer it from the absence of a revoke call.
        retiredIsRevoked: false,
        // Drive connection tier (§3.3): the rotation is itself a decision about WHICH store —
        // recorded here even though the per-grant audit (`file_share.granted`) is the primary
        // AC-F7 row, because a rotation can happen with no grant pending (the pre-emptive branch).
        storageKind: choice.kind, ...(choice.degradedFrom ? { degradedFrom: choice.degradedFrom } : {}),
      },
    });

    // RT5-06 (`docs/review/33-red-team-drive.md`, `docs/review/34-qa-drive.md` QA3-02):
    // architecture §3.4's operator-alert signal, raised for EVERY step-2/3 fallback delivery —
    // not only ones an exception in THIS process just caused (a customer account could already
    // be `revoked`/`retired` before this call ever runs, e.g. the daily `customer_credential_check`
    // found `invalid_grant` overnight), which is why this lives here, keyed on `choice.degradedFrom`
    // rather than on `recordAccountDegradation` having just fired. Raised through the SAME
    // `raiseOperatorAlert` chokepoint every other alert in this codebase uses, INSIDE this same
    // transaction, so the one-alert-per-(class, tenant, window) dedupe is inherited rather than
    // reimplemented (this module's own file header cites the identical reasoning for the canary).
    if (choice.degradedFrom) {
      await raiseOperatorAlert(tx, deps.queue, {
        class: 'integration.drive_unavailable', tenantId,
        subject: `a delivery fell back off tenant ${tenantId}'s customer Drive`,
        detail: { fileId: file.id, copyId: fresh.id, reason: input.reason },
      }, deps.clock.now(), deps.alertWindowSeconds);
    }

    return 'rotated';
  });
}

/**
 * Record a failed rotation OUTSIDE the transaction that rolled back. `attempts` and `last_error`
 * are what a dashboard reads to say "this file has failed to rotate four times", which is the
 * difference between an outage somebody notices and a file that silently stops delivering.
 */
async function recordRotationFailure(
  deps: SharingDeps,
  input: { tenantId: string; file: FileRecord; fromCopyId: string | null; reason: 'first_copy' | 'quota' | 'account_migration' },
  err: unknown,
): Promise<void> {
  // R16-4: a provider failure is recorded by its typed code and HTTP status only -- `err.message`
  // can carry the provider's own response body.
  const message = isProviderError(err)
    ? `${err.name}: ${err.code}${typeof err.detail['status'] === 'number' ? ` (HTTP ${err.detail['status']})` : ''}`
    : err instanceof Error ? `${err.name}: ${err.message}` : String(err);
  await deps.db.withTenant(input.tenantId, async (tx) => {
    const intent = await claimCopyIntent(tx, {
      tenantId: input.tenantId, fileId: input.file.id,
      fromCopyId: input.fromCopyId, reason: input.reason,
    });
    // Never walk a completed rotation back to `failed`: a late error after a successful swap
    // would otherwise erase the fact that the copy exists.
    if (intent.state === 'done') return;
    await failCopyIntent(tx, input.tenantId, intent.id, message);
  });
}

/**
 * `files.copy` where the provider offers it, our own canonical bytes where it does not. The
 * fallback is the entire reason `ports/blob-store` exists (architecture §3.1): Google and Zoho
 * are delivery channels, not the system of record.
 *
 * R13-4 (binding, `docs/design/13-…md`): a rotation whose TARGET account differs from the
 * current copy's account re-uploads from the blob store; it NEVER calls `files.copy`. A
 * cross-account copy is impossible under `drive.file` — the customer's grant cannot see an
 * object the platform account created, and vice versa — so the mismatch branch precedes the
 * try/catch entirely, exactly as the architecture doc specifies.
 */
async function copyOrReupload(
  deps: SharingDeps, from: FileCopyRow, file: FileRecord, accountId: string, rootFolderId: string | null,
): Promise<ExternalRef> {
  if (from.storageAccountId !== accountId) {
    return uploadFromBlob(deps, file, accountId, rootFolderId);
  }
  const ref: ExternalRef = { storageAccountId: from.storageAccountId, externalId: from.externalId! };
  try {
    return await deps.privateShare.copy(ref, file.name);
  } catch (err) {
    // A copy that is UNSUPPORTED or whose source is gone is recoverable from our own bytes. A
    // transient failure is not: retrying the copy is cheaper and keeps one object lineage.
    if (err instanceof NotFoundError || (isProviderError(err) && err.code === 'permanent')) {
      return uploadFromBlob(deps, file, accountId, rootFolderId);
    }
    throw err;
  }
}

async function uploadFromBlob(
  deps: SharingDeps, file: FileRecord, accountId: string, rootFolderId: string | null,
): Promise<ExternalRef> {
  // A HANDLE, not the bytes: the adapter resolves the key through the blob store it was composed
  // with, so the file never has to sit in this function's memory to be re-provisioned.
  const sizeBytes = await deps.blobStore.size({ key: file.blobKey });
  return deps.privateShare.upload({
    blob: { key: file.blobKey, sizeBytes, sha256: file.sha256 },
    name: file.name,
    folder: tenantFolder(file.tenantId),
    account: { id: accountId, rootFolderId },
  });
}

/** Every tenant's objects live under their own folder (PRD §5 Flow C: "under this tenant's folder"). */
export const tenantFolder = (tenantId: string): string => `swenlly/${tenantId}`;

/**
 * The pace check. Returns `null` when a grant may proceed, or the milliseconds to wait. A zero or
 * negative `pacePerMinute` would mean "never grant", so it is treated as "unpaced" — a
 * misconfiguration must not silently stop the product from delivering.
 */
async function checkPace(deps: SharingDeps, tenantId: string, copyId: string): Promise<number | null> {
  const pace = deps.config.pacePerMinute;
  if (!Number.isFinite(pace) || pace <= 0) return null;
  const windowMs = 60_000;
  const since = new Date(deps.clock.epochMs() - windowMs);
  const recent = await deps.db.withTenant(tenantId, (tx) => countRecentShares(tx, tenantId, copyId, since));
  if (recent < pace) return null;
  // Spread rather than blast: come back one window-slot later.
  return Math.ceil(windowMs / pace);
}

/** Which copy of this file this is — 1 for the first, 2 after one rotation. UX §2.7's `עותק N`. */
async function copyOrdinal(tx: Tx, tenantId: string, fileId: string, copyId: string): Promise<number> {
  const r = await tx.query<{ n: string }>(
    `SELECT count(*)::text AS n FROM file_copies fc
      WHERE fc.tenant_id=$1 AND fc.file_id=$2
        AND fc.created_at <= (SELECT created_at FROM file_copies WHERE tenant_id=$1 AND id=$3)`,
    [tenantId, fileId, copyId]);
  return Number(r.rows[0]?.n ?? '1');
}

export async function copiesOf(tx: Tx, tenantId: string, fileId: string): Promise<FileCopyRow[]> {
  const r = await tx.query<{
    id: string; file_id: string; storage_account_id: string; external_id: string | null;
    state: string; share_count: number; soft_threshold: number | null;
  }>(
    `SELECT id, file_id, storage_account_id, external_id, state::text AS state, share_count, soft_threshold
       FROM file_copies WHERE tenant_id=$1 AND file_id=$2 ORDER BY created_at`, [tenantId, fileId]);
  return r.rows.map((row) => ({
    id: row.id, fileId: row.file_id, storageAccountId: row.storage_account_id,
    externalId: row.external_id, state: row.state as FileCopyRow['state'],
    shareCount: row.share_count, softThreshold: row.soft_threshold,
  }));
}
