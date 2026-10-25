/**
 * apps/api/test/acceptance/DR-SEC.no-token-in-output.test.ts — AppSec M-1
 * (`docs/review/32-appsec-drive.md`): security review #3's "no secret in output" claim had no
 * falsifiable test. Architecture §7 item 9 and `docs/design/17-drive-connection-architecture.md`
 * both promised this exact file. CLAUDE.md §3: "a gate that has never been observed to fail has
 * not been tested" — so this file also carries the deliberately-failing variant that injects a
 * sentinel on purpose and asserts the scanner catches it, using the SAME scan function the real
 * end-to-end case uses (never a second, weaker copy of the check).
 *
 * Drives a full connect -> deliver -> refresh (forced rotation) -> revoke cycle with SENTINEL
 * token/secret values, then scans every output channel this build has for them:
 *   - captured logger output (the logger's own test sink, `level: 'debug'` — everything, not just
 *     what a default level would show);
 *   - `audit_log.detail` and `anomalies.detail`;
 *   - `inbound_quarantine` (`reason`/`auth_raw`);
 *   - every HTTP response body the flow returned (connect/callback/status/upload/disconnect, and
 *     the inbound webhook's own response);
 *   - the fake ESP's captured mail (`ports.outboundMail.sent`);
 *   - the operator-alert webhook body, via a real local HTTP capture server.
 *
 * This does NOT reuse `test/helpers/driveApp.ts`'s `createDriveTestApp` (it hard-codes
 * `silentLogger()`, has no way to inject a capturing sink, and does not touch this fix's allowed
 * files) — `createSecTestApp` below is the same wiring with a capturing logger, sentinel OAuth
 * client credentials, and an operator-alert webhook substituted in. Nor does it reuse
 * `test/helpers/fakeGoogleServer.ts`'s random `rt_${uuid()}`/`at_${uuid()}` token generation as
 * the "known sentinel" — that file is not this fix's to extend, and it has no way to force a
 * caller-chosen value. Instead the REAL access/refresh token values this run actually mints are
 * captured, as they cross the wire to the real `fetch` this process makes to the fake server's
 * token endpoint, into the sentinel set scanned below — "known" because this test captured them
 * itself, not because they were hard-coded in advance.
 */
import { after, before, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { parseConfig, type Config } from '../../src/config.ts';
import { createApp, type App } from '../../src/app.ts';
import { buildDriveIntegrationPorts, buildPorts } from '../../src/composition.ts';
import { createGDrivePrivateShare } from '../../src/adapters/gdrive/privateShare.ts';
import { createDriveTokenProvider } from '../../src/domain/integrations/driveCredentials.ts';
import { manualClock, type Clock } from '../../src/lib/clock.ts';
import { createLogger } from '../../src/lib/logger.ts';
import { baseScenario } from '../../src/adapters/fakes/scenarios.ts';
import { clusterIsUp, createTestDatabase, url } from '../helpers/db.ts';
import { testEnv, createTenant, type TestApp, type TestTenant } from '../helpers/app.ts';
import { signIn, type Session } from '../helpers/dashboard.ts';
import { startFakeGoogleServer, type FakeGoogleServer } from '../helpers/fakeGoogleServer.ts';
import { uploadTestFile, makeSubscriber } from '../helpers/files.ts';
import { deliverInbound } from '../helpers/inbound.ts';

const up = clusterIsUp();
if (!up) console.error('!! local cluster is not running — run `npm run db:up` (tests will FAIL, not skip)');

const REDIRECT_URI = 'https://app.swenlly.test/api/integrations/drive/callback';

/** A distinctive, never-otherwise-occurring literal — this test's OWN sentinel for the ONE value
 *  it fully controls (the OAuth client secret never appears in any response, only in the
 *  server-to-server exchange request body). Every access/refresh token is added to the same set
 *  at runtime, captured (not guessed) as described in this file's header. */
const SENTINEL_CLIENT_SECRET = 'sentinel-oauth-client-secret-Q7xN2k9pLm3vRtYcAe1Zb08';

type SecTestApp = TestApp & { server: FakeGoogleServer; driveConfig: Config };

async function createSecTestApp(label: string, alertWebhookUrl: string, clock: Clock): Promise<SecTestApp> {
  const ctx = await createTestDatabase(label);
  const server = await startFakeGoogleServer({
    redirectUri: REDIRECT_URI,
    clientId: 'sentinel-google-client-id-for-appsec-m1',
    clientSecret: SENTINEL_CLIENT_SECRET,
  });
  try {
    const tokenKek = randomBytes(32).toString('base64');
    const logs: Record<string, unknown>[] = [];
    const logger = createLogger({ level: 'debug', sink: (line) => logs.push(line) });
    const config = parseConfig(testEnv(ctx.database, {
      GOOGLE_CONNECT_ENABLED: 'true',
      TOKEN_KEK: tokenKek,
      DATABASE_SECRETS_URL: url('swenlly_secrets', ctx.database),
      GOOGLE_OAUTH_CLIENT_ID: server.clientId,
      GOOGLE_OAUTH_CLIENT_SECRET: server.clientSecret,
      GOOGLE_OAUTH_AUTHORIZE_URL: server.authorizeUrl,
      GOOGLE_OAUTH_TOKEN_URL: server.tokenUrl,
      GOOGLE_OAUTH_REVOKE_URL: server.revokeUrl,
      GDRIVE_BASE_URL: server.driveBaseUrl,
      GDRIVE_UPLOAD_URL: server.driveUploadUrl,
      OPERATOR_ALERT_WEBHOOK_URL: alertWebhookUrl,
      OPERATOR_ALERT_WEBHOOK_SECRET: 'sentinel-alert-webhook-signing-secret-value',
    }));

    const scenario = baseScenario('default');
    const driveIntegration = buildDriveIntegrationPorts(config);
    const driveAccessTokenProvider = createDriveTokenProvider({
      db: ctx.db, clock, kms: driveIntegration.kms, oauth: driveIntegration.driveOAuth, central: null,
    });
    const ports = buildPorts({
      config, clock, scenario, kms: driveIntegration.kms, driveOAuth: driveIntegration.driveOAuth,
    });
    const realPrivateShare = createGDrivePrivateShare({
      clientId: null, clientSecret: null, refreshToken: null,
      readBlob: (ref) => ports.blobStore.get(ref),
      baseUrl: server.driveBaseUrl, uploadUrl: server.driveUploadUrl,
      getAccessToken: driveAccessTokenProvider,
    });
    const finalPorts = { ...ports, privateShare: realPrivateShare };
    const app: App = createApp({ config, db: ctx.db, ports: finalPorts, clock, logger });

    return {
      app, db: ctx.db, database: ctx.database, config, clock, logs,
      inbound: ports.inboundMail as never, outbound: ports.outboundMail as never,
      privateShare: realPrivateShare as never,
      server, driveConfig: config,
      drop: async () => {
        await app.worker.stop();
        await app.http.close().catch(() => {});
        await ctx.drop();
        await server.close();
      },
    };
  } catch (err) {
    await ctx.drop().catch(() => {});
    await server.close().catch(() => {});
    throw err;
  }
}

/** Same shape as `test/helpers/dashboard.ts`'s `api()`, plus pushing the RAW response body into
 *  `sink` before parsing — that helper only ever returns the parsed body to its caller. */
async function apiCapture<T = unknown>(
  t: SecTestApp, session: Session | null, method: 'GET' | 'POST' | 'PATCH' | 'DELETE', url: string,
  sink: string[], body?: unknown,
): Promise<{ status: number; body: T }> {
  const headers: Record<string, string> = { 'content-type': 'application/json' };
  if (session) { headers['cookie'] = session.cookie; headers['x-swenlly-csrf'] = session.csrfToken; }
  const res = await t.app.http.inject({
    method, url, headers, ...(method === 'GET' ? {} : { payload: JSON.stringify(body ?? {}) }),
  });
  sink.push(res.body);
  let parsed: unknown = res.body;
  try { parsed = JSON.parse(res.body); } catch { /* an HTML or empty body is a valid outcome */ }
  return { status: res.statusCode, body: parsed as T };
}

/** Drive the real authorize URL end to end (same as `drive-connect.test.ts`'s own helper) and
 *  land on the app's own callback query string. */
async function driveAuthorizeToCallbackQuery(authorizeUrl: string): Promise<string> {
  const res = await fetch(authorizeUrl, { redirect: 'manual' });
  assert.equal(res.status, 302, `authorize must redirect: ${await res.text().catch(() => '')}`);
  const location = new URL(res.headers.get('location')!);
  assert.ok(location.toString().startsWith(REDIRECT_URI), 'redirect_uri must match byte-for-byte');
  return location.search;
}

/**
 * Wraps `fn` with a temporary `globalThis.fetch` that SNIFFS (never alters) any response from
 * `server.tokenUrl`, adding its `access_token`/`refresh_token` to `sentinels` — the real values
 * `oauthClient.ts`'s own `fetch()` call receives from the fake server for this run, captured at
 * the wire, not guessed in advance (see this file's header). Always restores the original fetch,
 * even on failure.
 */
async function withTokenCapture<T>(server: FakeGoogleServer, sentinels: Set<string>, fn: () => Promise<T>): Promise<T> {
  const original = globalThis.fetch;
  globalThis.fetch = (async (input: Parameters<typeof fetch>[0], init?: Parameters<typeof fetch>[1]) => {
    const res = await original(input, init);
    try {
      const urlStr = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
      if (urlStr.startsWith(server.tokenUrl)) {
        const body = await res.clone().json().catch(() => null) as
          { access_token?: string; refresh_token?: string } | null;
        if (body?.access_token) sentinels.add(body.access_token);
        if (body?.refresh_token) sentinels.add(body.refresh_token);
      }
    } catch { /* never let the sniff break the real call */ }
    return res;
  }) as typeof fetch;
  try {
    return await fn();
  } finally {
    globalThis.fetch = original;
  }
}

function startCapturingHttpServer(sink: string[]): Promise<{ url: string; close: () => Promise<void> }> {
  return new Promise((resolve) => {
    const server: Server = createServer((req, res) => {
      const chunks: Buffer[] = [];
      req.on('data', (c: Buffer) => chunks.push(c));
      req.on('end', () => {
        sink.push(Buffer.concat(chunks).toString('utf8'));
        res.writeHead(200, { 'content-type': 'application/json' });
        res.end('{"ok":true}');
      });
    });
    server.listen(0, '127.0.0.1', () => {
      const { port } = server.address() as AddressInfo;
      resolve({
        url: `http://127.0.0.1:${port}/alert`,
        close: () => new Promise<void>((r) => server.close(() => r())),
      });
    });
  });
}

/** The one gate both the real end-to-end case and the deliberately-failing variant call — never
 *  two separate implementations of "no sentinel here" (that would prove nothing about the real
 *  check). */
function assertChannelHasNoSentinel(channel: string, haystack: string, sentinels: ReadonlySet<string>): void {
  for (const sentinel of sentinels) {
    assert.ok(!haystack.includes(sentinel),
      `${channel} must never contain a token/secret value — found sentinel ${JSON.stringify(sentinel)}`);
  }
}

describe('AppSec M-1: no secret in any output channel, connect -> deliver -> refresh -> revoke', () => {
  let t: SecTestApp;
  let shop: TestTenant;
  let owner: Session;
  let alertServer: { url: string; close: () => Promise<void> };
  const alertBodies: string[] = [];
  const httpBodies: string[] = [];
  const sentinels = new Set<string>([SENTINEL_CLIENT_SECRET]);
  const clock = manualClock('2026-09-15T09:00:00.000Z');

  before(async () => {
    assert.ok(up, 'the PostgreSQL cluster must be running: bash scripts/db-up.sh');
    alertServer = await startCapturingHttpServer(alertBodies);
    t = await createSecTestApp('drsecoutput', alertServer.url, clock);
    shop = await createTenant(t.db, 'drsecshop');
    owner = await signIn(t, shop);
  });
  after(async () => {
    await t?.drop();
    await alertServer?.close();
  });

  it('the full cycle leaves no sentinel token/secret in any output channel', async () => {
    // ---- connect --------------------------------------------------------------------------
    t.server.nextAccount('m1-owner', { email: 'owner@personal.example', hd: null });
    const start = await apiCapture<{ authorizeUrl: string }>(
      t, owner, 'POST', '/api/integrations/drive/connect', httpBodies);
    assert.equal(start.status, 200);
    const qs = await withTokenCapture(t.server, sentinels,
      () => driveAuthorizeToCallbackQuery(start.body.authorizeUrl));
    const cb = await withTokenCapture(t.server, sentinels,
      () => apiCapture(t, owner, 'GET', `/api/integrations/drive/callback${qs}`, httpBodies));
    assert.equal(cb.status, 303);

    const statusAfterConnect = await apiCapture<{ connected: boolean }>(
      t, owner, 'GET', '/api/integrations/drive', httpBodies);
    assert.equal(statusAfterConnect.body.connected, true);

    // A pre-verified subscriber, same precedent as `drive-connect.test.ts`'s own A5 case — a
    // brand-new requester's FIRST request goes through a confirm-reply step (never touching
    // Drive at all) rather than an immediate share, which would prove nothing about a token.
    await makeSubscriber(t.db, shop.id, 'member@example.com');

    // ---- deliver (first access token fetch — an ordinary, non-rotating refresh) ------------
    // Over ATTACHMENT_MAX_BYTES (15 MB default, A6) — same precedent as A5's 20 MB file — so
    // this actually resolves through the customer-Drive SHARE lane (`getAccessToken` is only
    // ever called from there); a small file would go out as a direct email attachment and never
    // touch Drive or an access token at all.
    const file1 = await uploadTestFile(t, shop, { name: 'sentinel-1.pdf', sizeBytes: 20_000_000 });
    await withTokenCapture(t.server, sentinels, async () => {
      const result = await deliverInbound(t, {
        to: shop.address(`+file-${file1.requestToken}`), from: 'member@example.com', body: '',
        messageId: '<m1-deliver-1>',
      });
      httpBodies.push(JSON.stringify(result.body));
    });

    // ---- refresh, forced to ROTATE (security review #13) ----------------------------------
    // The access-token cache holds for 45 real-time minutes (`driveCredentials.ts`); advance
    // the SAME injected clock the whole app runs on past that so the next delivery calls
    // `oauth.refresh` again instead of serving the cached token.
    await clock.advance(46 * 60_000);
    t.server.setScenario({ rotateRefreshToken: true });
    const file2 = await uploadTestFile(t, shop, { name: 'sentinel-2.pdf', sizeBytes: 20_000_000 });
    await withTokenCapture(t.server, sentinels, async () => {
      const result = await deliverInbound(t, {
        to: shop.address(`+file-${file2.requestToken}`), from: 'member@example.com', body: '',
        messageId: '<m1-deliver-2>',
      });
      httpBodies.push(JSON.stringify(result.body));
    });
    t.server.resetScenario();

    const rotationAudit = await t.db.withTenant(shop.id, (tx) => tx.query(
      `SELECT 1 FROM audit_log WHERE tenant_id=$1 AND action='integration.token_rotated'`, [shop.id]));
    assert.equal(rotationAudit.rowCount, 1, 'the forced rotation must actually have happened — otherwise this test proves nothing about it');

    // ---- revoke (disconnect) ----------------------------------------------------------------
    const disc = await apiCapture(t, owner, 'POST', '/api/integrations/drive/disconnect', httpBodies);
    assert.equal(disc.status, 200);
    await withTokenCapture(t.server, sentinels, () => t.app.worker.drain());

    const statusAfterDisconnect = await apiCapture<{ connected: boolean }>(
      t, owner, 'GET', '/api/integrations/drive', httpBodies);
    assert.equal(statusAfterDisconnect.body.connected, false);

    // A sanity floor: this run must actually have captured MORE than just the client secret
    // (at least one real access/refresh token from the wire), or the whole exercise proves
    // nothing beyond "a string we never sent anywhere doesn't appear anywhere".
    assert.ok(sentinels.size >= 3,
      `expected the client secret plus at least one real access/refresh token pair captured; got ${sentinels.size}`);

    // ---- scan every output channel -----------------------------------------------------------
    const auditRows = await t.db.withSystem((tx) => tx.query<{ detail: unknown }>(
      `SELECT detail FROM audit_log`));
    assertChannelHasNoSentinel('audit_log.detail',
      auditRows.rows.map((r) => JSON.stringify(r.detail)).join('\n'), sentinels);

    const anomalyRows = await t.db.withSystem((tx) => tx.query<{ detail: unknown }>(
      `SELECT detail FROM anomalies`));
    assertChannelHasNoSentinel('anomalies.detail',
      anomalyRows.rows.map((r) => JSON.stringify(r.detail)).join('\n'), sentinels);

    const quarantineRows = await t.db.withSystem((tx) => tx.query<{ reason: string; auth_raw: string | null }>(
      `SELECT reason, auth_raw FROM inbound_quarantine`));
    assertChannelHasNoSentinel('inbound_quarantine',
      quarantineRows.rows.map((r) => `${r.reason} ${r.auth_raw ?? ''}`).join('\n'), sentinels);

    assertChannelHasNoSentinel('captured logger output',
      t.logs.map((l) => JSON.stringify(l)).join('\n'), sentinels);

    assertChannelHasNoSentinel('every HTTP response body the flow returned',
      httpBodies.join('\n'), sentinels);

    assertChannelHasNoSentinel('the fake ESP\'s captured mail',
      JSON.stringify(t.outbound.sent), sentinels);

    assertChannelHasNoSentinel('the operator-alert webhook body',
      alertBodies.join('\n'), sentinels);
  });

  it('deliberately-failing variant (CLAUDE.md §3): the SAME scan function catches a sentinel ' +
     'injected into an output channel on purpose', () => {
    const sentinel = 'sentinel-deliberately-injected-to-prove-the-gate-fails-fWn2k';
    const contaminated = `{"level":30,"msg":"a hurried debug line","leaked":"${sentinel}"}`;
    assert.throws(
      () => assertChannelHasNoSentinel('captured logger output (deliberately contaminated)',
        contaminated, new Set([sentinel])),
      /must never contain a token\/secret value/,
      'the scanner must actually fail when a sentinel IS present — a gate never observed to fail has not been tested');
  });
});
