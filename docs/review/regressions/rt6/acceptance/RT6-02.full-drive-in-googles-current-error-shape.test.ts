/**
 * RT6-02 (AI Red Team, pass 6 — **High**) — *the fix round replaced a substring regex with an
 * EXACT match on `errors[].reason`, and in doing so narrowed "your Drive is full" detection onto a
 * single OPTIONAL legacy field. Google's current unified error shape omits `errors[]`, and a full
 * Drive then lands in the `AuthError` bucket — degrading the account with `last_error_code='auth'`
 * and telling the owner to RECONNECT a Drive whose credential is perfectly fine.*
 *
 * THE CODE (`adapters/gdrive/privateShare.ts#fail`, as of the fix round):
 *
 *     const errorEntries = body.error?.errors ?? [];
 *     const reasonList   = errorEntries.map((e) => e.reason ?? '').filter(Boolean);
 *     const reasons      = errorEntries.map((e) => `${e.reason ?? ''} ${e.message ?? ''}`).join(' ');
 *     const text         = `${body.error?.message ?? ''} ${reasons}`.trim();
 *
 *     if (reasonList.includes('storageQuotaExceeded')) throw new StorageExhaustedError(…);   // ①
 *     if (patterns.some((p) => p.test(text)) || …)     throw new ShareQuotaExceededError(…); // ②
 *     …
 *     if (res.status === 401 || res.status === 403) {
 *       if (reasonList.includes('rateLimitExceeded')) throw new RateLimitedError(…);
 *       throw new AuthError('gdrive', `${what}: ${text || res.status}`);                      // ③
 *     }
 *
 * Note the ASYMMETRY, which is the whole finding: branch ② still matches against `text`, which
 * INCLUDES `body.error.message`. Branch ① does not — it reads `reasonList` only. So the
 * share-velocity condition is still detected from Google's message text while the storage-quota
 * condition is detected only from `errors[].reason`. Google's current JSON error model returns
 *
 *     { "error": { "code": 403, "message": "The user's Drive storage quota has been exceeded.",
 *                  "status": "RESOURCE_EXHAUSTED" } }
 *
 * with no `errors[]` array at all. `reasonList` is empty, ① and ② miss, and a permanently full
 * Drive is thrown as ③ `AuthError`.
 *
 * WHY IT MATTERS. The class is not cosmetic — it is the value that reaches the owner's screen.
 * `domain/sharing/engine.ts#recordAccountDegradation` writes `err.code` verbatim into
 * `storage_accounts.last_error_code`, and `apps/web/src/components/drive.tsx#explainDriveError`
 * renders UX §6.5's "הדרייב שלכם מלא" card only for `/quota/i.test(lastErrorCode)`. With `'auth'`
 * the owner is instead shown the cause-agnostic copy, whose own source comment says it exists so
 * that we never "tell the owner to go delete files in a Drive that has plenty of room" — here the
 * product makes the mirror-image mistake and never tells the owner to delete files in a Drive that
 * has no room at all. `lib/errors.ts`'s own `StorageExhaustedError` doc comment states the
 * contract this breaks: "the string is part of that contract, not free text".
 *
 * THE REQUIREMENT: architecture §2.5's detection table and R14-2's "one error, one outcome" are
 * stated over the CONDITION ("the account's own storage is full"), not over one JSON field that
 * happens to carry it. A classifier for a condition must not be satisfiable only by an optional
 * field of one of the provider's two error encodings.
 *
 * This drives the REAL adapter against a throwaway local stub standing in for Google's Drive
 * endpoint — the same technique `DR-SEC.no-fabricated-identity.test.ts` uses for the token
 * endpoint — because `test/helpers/fakeGoogleServer.ts` only ever emits the legacy `errors[]`
 * shape and is not this report's file to extend.
 */
import { after, before, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { createGDrivePrivateShare } from '../../src/adapters/gdrive/privateShare.ts';
import { StorageExhaustedError } from '../../src/lib/errors.ts';

/** Google's CURRENT unified error model for a full Drive: a `status`, a `message`, no `errors[]`. */
const MODERN_QUOTA_BODY = {
  error: {
    code: 403,
    message: "The user's Drive storage quota has been exceeded.",
    status: 'RESOURCE_EXHAUSTED',
  },
};

describe('RT6-02: a full Drive is classified as full in every shape Google reports it', () => {
  let stub: Server; let baseUrl: string; let uploadUrl: string;

  before(async () => {
    stub = createServer((_req, res) => {
      res.writeHead(403, { 'content-type': 'application/json' });
      res.end(JSON.stringify(MODERN_QUOTA_BODY));
    });
    await new Promise<void>((resolve) => stub.listen(0, '127.0.0.1', resolve));
    const { port } = stub.address() as AddressInfo;
    baseUrl = `http://127.0.0.1:${port}/drive/v3`;
    uploadUrl = `http://127.0.0.1:${port}/upload/drive/v3`;
  });
  after(async () => { await new Promise<void>((resolve) => stub.close(() => resolve())); });

  const adapter = () => createGDrivePrivateShare({
    clientId: null, clientSecret: null, refreshToken: null,
    readBlob: async () => Buffer.from('bytes'),
    baseUrl, uploadUrl,
    getAccessToken: async () => 'an-access-token',
  });

  it('files.create raises StorageExhaustedError when Google omits errors[] and reports RESOURCE_EXHAUSTED', async () => {
    let thrown: unknown;
    try {
      await adapter().upload({
        blob: { key: 'k', sizeBytes: 5, sha256: 'x' },
        name: 'big.pdf', folder: 'swenlly/t', account: { id: 'acct', rootFolderId: null },
      });
    } catch (err) { thrown = err; }

    assert.ok(thrown instanceof StorageExhaustedError,
      'a full Drive reported in Google\'s CURRENT error shape (no `errors[]`, `status: '
      + '"RESOURCE_EXHAUSTED"`, the condition stated in `error.message`) was classified as '
      + `\`${(thrown as { name?: string })?.name}\` instead of StorageExhaustedError. `
      + '`fail()` reads the storage-quota condition ONLY from `errors[].reason` — the optional '
      + 'legacy field — while the sibling share-quota branch on the very next line still matches '
      + 'against `body.error.message`. The condition is the same; only the encoding changed.');

    assert.equal((thrown as StorageExhaustedError).code, 'storage_quota_exceeded',
      '`err.code` is written verbatim to `storage_accounts.last_error_code` '
      + '(`engine.ts#recordAccountDegradation`) and `apps/web`\'s `explainDriveError` renders UX '
      + '§6.5\'s "הדרייב שלכם מלא" card only for a code matching /quota/i. Any other code shows the '
      + 'owner the wrong card for a Drive that is simply out of space.');
  });

  it('files.copy classifies the same condition the same way — one error, one outcome, at every entrance', async () => {
    let thrown: unknown;
    try { await adapter().copy({ storageAccountId: 'acct', externalId: 'obj' }, 'copy.pdf'); }
    catch (err) { thrown = err; }
    assert.ok(thrown instanceof StorageExhaustedError,
      'the rotation path (`engine.ts#copyOrReupload` → `privateShare.copy`) classifies the '
      + 'identical response differently from the upload path, so which owner-facing card is shown '
      + 'for a full Drive depends on which call happened to hit the ceiling first');
  });
});
