/**
 * apps/api/test/acceptance/DR-SEC.no-fabricated-identity.test.ts — AppSec M-2
 * (`docs/review/32-appsec-drive.md`): `externalAccountId = tokenResp.idToken?.sub ?? randomUUID()`
 * silently fabricated an identity whenever Google's token response carried no usable `id_token`,
 * defeating `storage_accounts_one_tenant_per_google_account` (migration 0211, keyed on
 * `(provider, external_account_id)` — a fresh random id never collides) and the R13-2 Workspace
 * signal, with nothing in the product noticing.
 *
 * These two cases drive `domain/integrations/driveConnect.ts`'s `startConnect`/`handleCallback`
 * DIRECTLY (not through the fake-Google-server HTTP surface `test/helpers/fakeGoogleServer.ts`
 * models, which has no scenario for "granted, but no id_token" and is not this fix's file to
 * extend) with a substituted `oauth: OAuthClientPort`, so each can construct the exact token
 * response shape it needs:
 *
 *   1. missing id_token entirely (a provider hiccup, or a user unticking `email` on Google's
 *      granular-consent screen — §6.3's own unverified-live item) — must refuse, not fabricate.
 *   2. a present, but FORGED, id_token whose `aud` does not match this client's id (a `hd` forged
 *      to `swenlly.com` alongside it, exactly the amplifying chain AppSec finding L-1 describes)
 *      — driven through the REAL `adapters/gdrive/oauthClient.ts` client against a throwaway local
 *      HTTP stub standing in for Google's token endpoint, so the assertion is that the actual
 *      `decodeIdToken` aud/iss gate (security review #7) is what refuses it, not a mock's opinion
 *      — proving `sub`/`email`/`hd` are read only AFTER that gate passes, never unverified.
 *
 * Both must end with: no `storage_accounts` row, no vault secret, and the connection state
 * (`readStatus`) unchanged — the identical bar `test/acceptance/drive-connect.test.ts`'s own
 * "scope refused" case holds partial-grant refusal to.
 */
import { after, before, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { clusterIsUp } from '../helpers/db.ts';
import { createTenant } from '../helpers/app.ts';
import { signIn, type Session } from '../helpers/dashboard.ts';
import { createDriveTestApp, type DriveTestApp } from '../helpers/driveApp.ts';
import { startConnect, handleCallback, readStatus, type DriveConnectDeps } from '../../src/domain/integrations/driveConnect.ts';
import { DRIVE_OAUTH_SCOPE, type OAuthClientPort } from '../../src/ports/oauth.ts';
import { createGoogleOAuthClient } from '../../src/adapters/gdrive/oauthClient.ts';
import { sha256Hex } from '../../src/lib/secrets.ts';

const up = clusterIsUp();
if (!up) console.error('!! local cluster is not running — run `npm run db:up` (tests will FAIL, not skip)');

describe('AppSec M-2: no fabricated external_account_id when the id_token is missing or forged', () => {
  let t: DriveTestApp;
  let shop: Awaited<ReturnType<typeof createTenant>>;
  let owner: Session;

  before(async () => {
    assert.ok(up, 'the PostgreSQL cluster must be running: bash scripts/db-up.sh');
    t = await createDriveTestApp({ label: 'drivenofabricate' });
    shop = await createTenant(t.db, 'nofabshop');
    owner = await signIn(t, shop);
  });
  after(async () => { await t?.drop(); });

  function depsWith(oauth: OAuthClientPort): DriveConnectDeps {
    return {
      db: t.db, clock: t.clock, queue: t.app.queue, oauth, kms: t.app.ports.kms,
      pkceSecret: t.driveConfig.driveConnect.pkceSecret,
      alertWindowSeconds: t.driveConfig.alerts.windowSeconds,
      stateTtlSeconds: t.driveConfig.driveConnect.stateTtlSeconds,
      quota: t.app.ports.driveQuota, quotaHeadroomBytes: t.driveConfig.driveConnect.quotaHeadroomBytes,
    };
  }

  async function noAccountConnected(): Promise<void> {
    const status = await t.db.withTenant(shop.id, (tx) => readStatus(tx, shop.id, t.clock.now()));
    assert.equal(status.connected, false, 'a refused grant must never leave the tenant connected');
    const vaultCount = await withSecretsRaw(t, (client) => client.query(
      `SELECT count(*)::text AS n FROM storage_account_secrets`));
    assert.equal(vaultCount.rows[0].n, '0', 'a refused grant must never write a vault secret');
  }

  it('missing id_token entirely: the connection is refused, not fabricated', async () => {
    const revoked: string[] = [];
    const mockOauth: OAuthClientPort = {
      provider: 'google',
      authorizeUrl: ({ state }) => `https://mock.example/authorize?state=${encodeURIComponent(state)}`,
      exchangeCode: async () => ({
        accessToken: 'sentinel-no-idtoken-access', refreshToken: 'sentinel-no-idtoken-refresh',
        expiresInSeconds: 3600, scope: DRIVE_OAUTH_SCOPE, idToken: null,
      }),
      refresh: async () => { throw new Error('not used by this test'); },
      revoke: async (token) => { revoked.push(token); },
    };
    const deps = depsWith(mockOauth);

    const start = await startConnect(deps, { tenantId: shop.id, userId: owner.userId, sessionKey: sha256Hex('no-idtoken-session') });
    const state = new URL(start.authorizeUrl).searchParams.get('state')!;

    const outcome = await handleCallback(deps, {
      tenantId: shop.id, userId: owner.userId, sessionKey: sha256Hex('no-idtoken-session'),
      code: 'irrelevant-code', state, error: null,
    });
    assert.equal(outcome.kind, 'scope_refused');

    assert.deepEqual(revoked.sort(), ['sentinel-no-idtoken-access', 'sentinel-no-idtoken-refresh'].sort(),
      'both the access and refresh tokens received must be revoked, same as the drive.file scope-refusal path');

    const auditRow = await t.db.withTenant(shop.id, (tx) => tx.query<{ detail: { reason?: string } }>(
      `SELECT detail FROM audit_log WHERE tenant_id=$1 AND action='integration.connect_scope_refused'
        ORDER BY occurred_at DESC LIMIT 1`, [shop.id]));
    assert.equal(auditRow.rows.length, 1, 'the refusal must be audited, not silent');
    assert.equal(auditRow.rows[0]!.detail.reason, 'no_id_token');

    await noAccountConnected();
  });

  it('a forged id_token (wrong aud, forged hd) is refused by the REAL oauth client\'s aud/iss ' +
     'gate — sub/email/hd are never read unverified', async () => {
    // A throwaway local HTTP stub standing in for Google's token endpoint — NOT
    // `test/helpers/fakeGoogleServer.ts` (this fix does not touch that file), and deliberately
    // dumber than it: it always returns the one forged response below, regardless of the request
    // body, because this test only needs to prove what the REAL `oauthClient.ts` does when handed
    // one.
    const forgedIdToken = [
      Buffer.from(JSON.stringify({ alg: 'none', typ: 'JWT' })).toString('base64url'),
      Buffer.from(JSON.stringify({
        sub: 'attacker-sub', email: 'attacker@evil.example', hd: 'swenlly.com',
        aud: 'not-the-real-client-id.apps.googleusercontent.com', iss: 'https://accounts.google.com',
      })).toString('base64url'),
      'unsigned',
    ].join('.');
    const server: Server = createServer((req, res) => {
      const chunks: Buffer[] = [];
      req.on('data', (c: Buffer) => chunks.push(c));
      req.on('end', () => {
        res.writeHead(200, { 'content-type': 'application/json' });
        res.end(JSON.stringify({
          access_token: 'sentinel-forged-access', refresh_token: 'sentinel-forged-refresh',
          expires_in: 3600, scope: DRIVE_OAUTH_SCOPE, id_token: forgedIdToken,
        }));
      });
    });
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    try {
      const { port } = server.address() as AddressInfo;
      const realOauth = createGoogleOAuthClient({
        clientId: 'the-real-client-id.apps.googleusercontent.com', clientSecret: 'the-real-secret',
        redirectUri: 'https://app.swenlly.test/api/integrations/drive/callback',
        tokenUrl: `http://127.0.0.1:${port}/token`,
      });
      const deps = depsWith(realOauth);

      const start = await startConnect(deps, { tenantId: shop.id, userId: owner.userId, sessionKey: sha256Hex('forged-session') });
      const state = new URL(start.authorizeUrl).searchParams.get('state')!;

      const outcome = await handleCallback(deps, {
        tenantId: shop.id, userId: owner.userId, sessionKey: sha256Hex('forged-session'),
        code: 'irrelevant-code', state, error: null,
      });
      assert.equal(outcome.kind, 'error');
      if (outcome.kind === 'error') assert.equal(outcome.reason, 'token_exchange_failed');

      const auditRow = await t.db.withTenant(shop.id, (tx) => tx.query<{ detail: { reason?: string } }>(
        `SELECT detail FROM audit_log WHERE tenant_id=$1 AND action='integration.connect_denied'
          ORDER BY occurred_at DESC LIMIT 1`, [shop.id]));
      assert.equal(auditRow.rows.length, 1);
      assert.equal(auditRow.rows[0]!.detail.reason, 'token_exchange_failed');

      const status = await t.db.withTenant(shop.id, (tx) => readStatus(tx, shop.id, t.clock.now()));
      assert.equal(status.accountEmail, null, 'the forged email must never surface, connected or not');
      await noAccountConnected();
    } finally {
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
  });
});

/** Same test-only escape hatch `drive-connect.test.ts` uses — the vault repository exposes no
 *  count-everything helper on purpose. */
async function withSecretsRaw<T>(t: DriveTestApp, fn: (client: import('pg').Client) => Promise<T>): Promise<T> {
  const pgMod = await import('pg');
  const { url } = await import('../helpers/db.ts');
  const client = new pgMod.default.Client({ connectionString: url('swenlly_secrets', t.database) });
  await client.connect();
  try { return await fn(client); } finally { await client.end(); }
}
