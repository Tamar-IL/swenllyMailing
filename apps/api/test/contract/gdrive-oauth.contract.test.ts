/**
 * apps/api/test/contract/gdrive-oauth.contract.test.ts — architecture §6.1/§6.2, D2's own list:
 * "prove the gates fail first" — a wrong PKCE verifier, a wrong redirect_uri, a widened scope, a
 * reused code each 400 before anything else is built on top of it. Mirrors
 * `test/contract/blob-store.contract.test.ts`'s precedent: construct the REAL adapter directly
 * against the fake server, never through `parseConfig`/`NODE_ENV=test`'s live-provider gate
 * (composition.ts's own comment on why `PROVIDER_PRIVATE_SHARE=gdrive` cannot be selected under
 * `NODE_ENV=test` — this file is the S3-precedent's resolution of that exact tension).
 */
import { after, before, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { createGoogleOAuthClient } from '../../src/adapters/gdrive/oauthClient.ts';
import { createGDrivePrivateShare } from '../../src/adapters/gdrive/privateShare.ts';
import { derivePkceVerifier, pkceChallengeFor } from '../../src/lib/pkce.ts';
import { startFakeGoogleServer, type FakeGoogleServer } from '../helpers/fakeGoogleServer.ts';
import {
  CredentialRevokedError, NotFoundError, ShareQuotaExceededError, StorageExhaustedError,
} from '../../src/lib/errors.ts';

const REDIRECT_URI = 'https://app.swenlly.test/api/integrations/drive/callback';
const PKCE_SECRET = 'test-pkce-secret';

describe('adapters/gdrive/oauthClient.ts against test/helpers/fakeGoogleServer.ts', () => {
  let server: FakeGoogleServer;

  before(async () => { server = await startFakeGoogleServer({ redirectUri: REDIRECT_URI }); });
  after(async () => { await server.close(); });

  function client() {
    return createGoogleOAuthClient({
      clientId: server.clientId, clientSecret: server.clientSecret, redirectUri: REDIRECT_URI,
      authorizeUrl: server.authorizeUrl, tokenUrl: server.tokenUrl, revokeUrl: server.revokeUrl,
    });
  }

  /** Drives the real client's authorizeUrl, follows the fake redirect, and returns the callback's code+state. */
  async function connectHappyPath(accountKey: string): Promise<{ code: string; state: string; scope: string }> {
    server.nextAccount(accountKey);
    const oauth = client();
    const state = 'state-' + accountKey;
    const verifier = derivePkceVerifier(PKCE_SECRET, state);
    const url = oauth.authorizeUrl({ state, codeChallenge: pkceChallengeFor(verifier) });
    const res = await fetch(url, { redirect: 'manual' });
    assert.equal(res.status, 302, `authorize must redirect: ${await res.text().catch(() => '')}`);
    const location = new URL(res.headers.get('location')!);
    assert.equal(location.searchParams.get('error'), null);
    return {
      code: location.searchParams.get('code')!, state: location.searchParams.get('state')!,
      scope: location.searchParams.get('scope')!,
    };
  }

  it('happy path: authorize -> exchange -> a working access token, refresh_token and id_token', async () => {
    server.resetScenario();
    const { code, state } = await connectHappyPath('happy-1');
    const oauth = client();
    const verifier = derivePkceVerifier(PKCE_SECRET, state);
    const resp = await oauth.exchangeCode({ code, codeVerifier: verifier });
    assert.ok(resp.accessToken);
    assert.ok(resp.refreshToken);
    assert.ok(resp.idToken);
    assert.equal(resp.idToken!.sub, 'happy-1');
    assert.equal(resp.idToken!.hd, null, 'personal account: no hd claim');
  });

  it('security review #8: the authorize URL carries EXACTLY the frozen three-scope set', async () => {
    const oauth = client();
    const url = oauth.authorizeUrl({ state: 's', codeChallenge: pkceChallengeFor(derivePkceVerifier(PKCE_SECRET, 's')) });
    const scope = new URL(url).searchParams.get('scope');
    assert.equal(scope, 'openid email https://www.googleapis.com/auth/drive.file');
  });

  it('the fake server 400s a WRONG redirect_uri byte-for-byte (security review #9\'s sibling)', async () => {
    const oauth = createGoogleOAuthClient({
      clientId: server.clientId, clientSecret: server.clientSecret,
      redirectUri: 'https://app.swenlly.test/api/integrations/drive/callback/EXTRA',
      authorizeUrl: server.authorizeUrl, tokenUrl: server.tokenUrl, revokeUrl: server.revokeUrl,
    });
    const url = oauth.authorizeUrl({ state: 's', codeChallenge: pkceChallengeFor(derivePkceVerifier(PKCE_SECRET, 's')) });
    const res = await fetch(url, { redirect: 'manual' });
    assert.equal(res.status, 400);
  });

  it('a WRONG PKCE verifier is refused BY THE SERVER at exchange time (D2: prove the gate fails first)', async () => {
    const { code } = await connectHappyPath('pkce-mismatch');
    const oauth = client();
    await assert.rejects(
      () => oauth.exchangeCode({ code, codeVerifier: 'not-the-real-verifier-at-all-wrong' }),
    );
  });

  it('a reused authorization code is refused the SECOND time (security review #4)', async () => {
    const { code, state } = await connectHappyPath('reuse-1');
    const oauth = client();
    const verifier = derivePkceVerifier(PKCE_SECRET, state);
    await oauth.exchangeCode({ code, codeVerifier: verifier });
    await assert.rejects(() => oauth.exchangeCode({ code, codeVerifier: verifier }));
  });

  it('security review #7: a foreign id_token aud/iss refuses the connection', async () => {
    server.setScenario({ foreignIdToken: true });
    const { code, state } = await connectHappyPath('foreign-aud');
    const oauth = client();
    await assert.rejects(() => oauth.exchangeCode({ code, codeVerifier: derivePkceVerifier(PKCE_SECRET, state) }));
    server.resetScenario();
  });

  it('§1.6: a partial grant (drive.file unticked) is visible on the granted `scope`', async () => {
    server.setScenario({ partialGrant: true });
    const { code, state, scope } = await connectHappyPath('partial-1');
    assert.ok(!scope.includes('drive.file'));
    const oauth = client();
    const resp = await oauth.exchangeCode({ code, codeVerifier: derivePkceVerifier(PKCE_SECRET, state) });
    assert.ok(!resp.scope.split(' ').includes('https://www.googleapis.com/auth/drive.file'));
    server.resetScenario();
  });

  it('§1.6: a superset grant is visible on the granted `scope`, never silently trimmed', async () => {
    server.setScenario({ supersetGrant: true });
    const { scope } = await connectHappyPath('superset-1');
    assert.ok(scope.includes('drive.metadata.readonly'));
    server.resetScenario();
  });

  it('§1.6: missing refresh_token on the token response is visible to the caller', async () => {
    server.setScenario({ missingRefreshToken: true });
    const { code, state } = await connectHappyPath('norefresh-1');
    const oauth = client();
    const resp = await oauth.exchangeCode({ code, codeVerifier: derivePkceVerifier(PKCE_SECRET, state) });
    assert.equal(resp.refreshToken, null);
    server.resetScenario();
  });

  it('§2.5: invalid_grant on a REFRESH throws CredentialRevokedError — and ONLY on refresh', async () => {
    server.resetScenario();
    const { code, state } = await connectHappyPath('revoke-detect');
    const oauth = client();
    const resp = await oauth.exchangeCode({ code, codeVerifier: derivePkceVerifier(PKCE_SECRET, state) });

    server.setScenario({ revokedGrant: true });
    await assert.rejects(() => oauth.refresh(resp.refreshToken!), CredentialRevokedError);
    server.resetScenario();
  });

  it('§2.5 rotation: a refresh returns a NEW refresh_token when the scenario says so', async () => {
    server.resetScenario();
    const { code, state } = await connectHappyPath('rotate-1');
    const oauth = client();
    const first = await oauth.exchangeCode({ code, codeVerifier: derivePkceVerifier(PKCE_SECRET, state) });

    server.setScenario({ rotateRefreshToken: true });
    const refreshed = await oauth.refresh(first.refreshToken!);
    assert.ok(refreshed.refreshToken);
    assert.notEqual(refreshed.refreshToken, first.refreshToken);
    // The OLD refresh token must no longer work (the fake server actually deletes it on rotation).
    await assert.rejects(() => oauth.refresh(first.refreshToken!));
    server.resetScenario();
  });

  it('revoke: 200 for a live token, and 400 invalid_token (already dead) both count as success', async () => {
    server.resetScenario();
    const { code, state } = await connectHappyPath('revoke-1');
    const oauth = client();
    const resp = await oauth.exchangeCode({ code, codeVerifier: derivePkceVerifier(PKCE_SECRET, state) });
    await oauth.revoke(resp.refreshToken!); // must not throw
    await oauth.revoke('a-token-that-was-never-issued'); // 400 invalid_token — also must not throw
  });

  it('revoke: revokeFails(n) fails n times then succeeds — proves the retry-exhaustion path has something real to exhaust', async () => {
    server.resetScenario();
    const { code, state } = await connectHappyPath('revoke-fails');
    const oauth = client();
    const resp = await oauth.exchangeCode({ code, codeVerifier: derivePkceVerifier(PKCE_SECRET, state) });
    server.setScenario({ revokeFails: 2 });
    await assert.rejects(() => oauth.revoke(resp.refreshToken!));
    await assert.rejects(() => oauth.revoke(resp.refreshToken!));
    await oauth.revoke(resp.refreshToken!); // third attempt succeeds
    server.resetScenario();
  });
});

describe('adapters/gdrive/privateShare.ts (the REAL adapter) against the fake Drive surface', () => {
  let server: FakeGoogleServer;

  before(async () => { server = await startFakeGoogleServer({ redirectUri: REDIRECT_URI }); });
  after(async () => { await server.close(); });

  function driveFor(accountId: string, accessToken: string) {
    return createGDrivePrivateShare({
      clientId: null, clientSecret: null, refreshToken: null,
      readBlob: async () => Buffer.from('hello from the drive-connect contract test'),
      baseUrl: server.driveBaseUrl, uploadUrl: server.driveUploadUrl,
      getAccessToken: async () => accessToken,
    });
  }

  it('upload -> addViewer works end to end against the fake Drive surface', async () => {
    server.resetScenario();
    const seeded = server.seedAccount('acct-1');
    const drive = driveFor('storage-account-uuid-1', await freshAccessToken(server, seeded.refreshToken));
    const ref = await drive.upload({
      blob: { key: 'k', sizeBytes: 10, sha256: 'x' }, name: 'f.pdf', folder: 't/1',
      account: { id: 'storage-account-uuid-1', rootFolderId: null },
    });
    const grant = await drive.addViewer(ref, 'someone@example.com');
    assert.ok(grant.permissionId);
    assert.ok(grant.openUrl.includes(ref.externalId));
  });

  it("drive.file semantics: a file id minted for a DIFFERENT account 404s, never resolves", async () => {
    server.resetScenario();
    const a = server.seedAccount('cross-a');
    const b = server.seedAccount('cross-b');
    const tokenA = await freshAccessToken(server, a.refreshToken);
    const tokenB = await freshAccessToken(server, b.refreshToken);
    const driveA = driveFor('acct-a', tokenA);
    const driveB = driveFor('acct-b', tokenB);
    const ref = await driveA.upload({
      blob: { key: 'k', sizeBytes: 10, sha256: 'x' }, name: 'f.pdf', folder: 't/1',
      account: { id: 'acct-a', rootFolderId: null },
    });
    await assert.rejects(() => driveB.addViewer(ref, 'x@example.com'), NotFoundError);
  });

  it('shareCap(n): the nth+1 grant on the SAME file throws ShareQuotaExceededError', async () => {
    server.resetScenario();
    server.setScenario({ shareCap: 2 });
    const seeded = server.seedAccount('cap-1');
    const drive = driveFor('acct-cap', await freshAccessToken(server, seeded.refreshToken));
    const ref = await drive.upload({
      blob: { key: 'k', sizeBytes: 10, sha256: 'x' }, name: 'f.pdf', folder: 't/1',
      account: { id: 'acct-cap', rootFolderId: null },
    });
    await drive.addViewer(ref, 'one@example.com');
    await drive.addViewer(ref, 'two@example.com');
    await assert.rejects(() => drive.addViewer(ref, 'three@example.com'), ShareQuotaExceededError);
    server.resetScenario();
  });

  it('storageQuotaExceeded on upload is a distinct, mapped failure (§2.5\'s quota row)', async () => {
    // QA3-02 (`docs/review/34-qa-drive.md`): this used to assert only `assert.rejects(...)` with
    // no class check — "a gate that cannot observe the property it is named for" (`CLAUDE.md`
    // §3). Before this fix, `storageQuotaExceeded` was misclassified as a `RateLimitedError`
    // (the same class this test's own `shareCap` case above legitimately produces), so the old,
    // classless assertion passed on the WRONG class just as happily as the right one — the exact
    // way this shipped green. Asserting the specific class is what makes this gate able to fail.
    server.resetScenario();
    server.setScenario({ storageQuotaExceeded: true, storageQuotaEnvelope: 'legacy' });
    const seeded = server.seedAccount('quota-1');
    const drive = driveFor('acct-quota', await freshAccessToken(server, seeded.refreshToken));
    await assert.rejects(() => drive.upload({
      blob: { key: 'k', sizeBytes: 10, sha256: 'x' }, name: 'f.pdf', folder: 't/1',
      account: { id: 'acct-quota', rootFolderId: null },
    }), StorageExhaustedError);
    server.resetScenario();
  });

  it('storageQuotaExceeded in Google\'s CURRENT unified envelope (RT6-02) is the same mapped failure', async () => {
    // RT6-02 (`docs/review/35-red-team-drive-pass2.md`): Google's current error model carries no
    // `errors[]` at all — `{ error: { status: 'RESOURCE_EXHAUSTED', message: "...storage quota
    // has been exceeded..." } }`. The fix round's `errors[].reason`-only detector missed this
    // shape entirely and threw `AuthError` instead — the exact regression this test is filed
    // against, driven through the SAME fake-server/real-adapter path as the legacy case above
    // rather than only the throwaway local stub `RT6-02....test.ts` uses.
    server.resetScenario();
    server.setScenario({ storageQuotaExceeded: true, storageQuotaEnvelope: 'modern' });
    const seeded = server.seedAccount('quota-2');
    const drive = driveFor('acct-quota-2', await freshAccessToken(server, seeded.refreshToken));
    await assert.rejects(() => drive.upload({
      blob: { key: 'k', sizeBytes: 10, sha256: 'x' }, name: 'f.pdf', folder: 't/1',
      account: { id: 'acct-quota-2', rootFolderId: null },
    }), StorageExhaustedError);
    server.resetScenario();
  });
});

/** Mint one access token via a real refresh, for tests that only need Drive-surface calls. */
async function freshAccessToken(server: FakeGoogleServer, refreshToken: string): Promise<string> {
  const res = await fetch(server.tokenUrl, {
    method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({
      grant_type: 'refresh_token', refresh_token: refreshToken,
      client_id: server.clientId, client_secret: server.clientSecret,
    }),
  });
  const json = (await res.json()) as { access_token: string };
  return json.access_token;
}
