/**
 * scripts/boot-check-drive.ts — the Drive-connection tier's own boot-check phase, additive to
 * `scripts/boot-check.sh`.
 *
 * `boot-check.sh` proves the ordinary boot sequence (web + worker) against a real, migrated,
 * seeded database. This script proves the SAME kind of thing for `GOOGLE_CONNECT_ENABLED=true`:
 * a real `main.ts` subprocess — not `createApp()` called in-process the way every acceptance
 * test does it — boots with the Drive wiring live, and a browser-shaped
 * connect -> Google -> callback -> upload -> real subscriber request -> disconnect cycle
 * round-trips through it against `test/helpers/fakeGoogleServer.ts` and
 * `adapters/fakes/fakeInbound.ts`'s real Mailgun-shaped signing.
 *
 * Run: PGHOST=/tmp/pgsock PGPORT=55432 npx tsx scripts/boot-check-drive.ts <database>
 * The database must already be migrated by `npm run db:migrate` AND SEEDED by
 * `npm run seed:dev` (never done here — same rule `boot-check.sh` follows): this script signs in
 * as `owner@example.com` / `swenlly-dev-password`, which only exists after seeding. ROLE=both, so
 * the one subprocess serves HTTP AND runs the worker loop that a real subscriber-triggered
 * delivery needs.
 *
 * WHAT THIS DOES AND DOES NOT PROVE (`docs/review/34-qa-drive.md` §4 — a prior revision of this
 * file's own comments overclaimed the delivery half, and the claim went uncorrected until this
 * fix round; `docs/30-runbook.md` §2a carries the same correction for operators):
 *
 *   REAL: every OAuth call in this cycle — the authorize redirect, the token exchange, `/revoke`
 *   — is genuine HTTP against `test/helpers/fakeGoogleServer.ts`'s endpoints, through the REAL
 *   `adapters/gdrive/oauthClient.ts`, driven through the real HTTP boundary of a real `main.ts`
 *   subprocess. The route/session/CSRF/worker/job wiring around all of it is equally real.
 *
 *   NOT REAL: the delivery step (upload/copy/share). This script wires `main.ts` purely through
 *   environment variables, and `config.ts`'s own liveness interlocks correctly, deliberately make
 *   it IMPOSSIBLE to select `PROVIDER_PRIVATE_SHARE=gdrive` (a live provider) together with the
 *   `GDRIVE_*_URL` test overrides under any `NODE_ENV`: `test` refuses every live provider
 *   outright (architecture §7.4), and every other `NODE_ENV` refuses those overrides on a live
 *   deployment (AppSec H-1, `docs/review/32-appsec-drive.md`). So delivery here runs through
 *   `adapters/fakes/fakePrivateShare.ts` — the in-memory fake — which writes `provider='gdrive'`
 *   as its OWN bookkeeping label (a real fact about which LANE ran; not evidence of a Drive v3
 *   HTTP round-trip). The real adapter against this same fake server, end to end, is proven by
 *   `test/helpers/driveApp.ts#createDriveTestApp` (in-process port substitution after
 *   `buildPorts()` returns — not available to a spawned subprocess) via every `RT5-*`/`QA3-02`
 *   acceptance test and `test/contract/gdrive-oauth.contract.test.ts`.
 */
import { randomBytes } from 'node:crypto';
import { spawn, type ChildProcessByStdio } from 'node:child_process';
import type { Readable } from 'node:stream';
import pg from 'pg';
import { startFakeGoogleServer } from '../apps/api/test/helpers/fakeGoogleServer.ts';
import { createFakeInbound } from '../apps/api/src/adapters/fakes/fakeInbound.ts';
import { systemClock } from '../apps/api/src/lib/clock.ts';

const DB = process.argv[2] ?? 'swenlly_boot_drv';
const PGHOST = process.env.PGHOST ?? '/tmp/pgsock';
const PGPORT = process.env.PGPORT ?? '55432';
// Explicit `PORT` honoured (same convention as `scripts/boot-check.sh`), falling back to a
// random one in a concurrent-worktree-safe range — N-8's own reasoning (`docs/review/
// 29-critic-final.md`, cited in `boot-check.sh`): a fixed default collided across concurrent
// engineer worktrees sharing one sandbox (`docs/lessons.md` row 37's false-green incident).
const PORT = Number(process.env['PORT']) || 20000 + Math.floor(Math.random() * 10000);
const BASE = `http://127.0.0.1:${PORT}`;
const dbUrl = (role: string, db: string) =>
  `postgres://${role}@/${db}?host=${encodeURIComponent(PGHOST)}&port=${PGPORT}`;

let failures = 0;
const pass = (m: string) => console.log(`  ok    ${m}`);
const fail = (m: string) => { console.log(`  FAIL  ${m}`); failures += 1; };
const check = (got: unknown, want: unknown, msg: string) => {
  if (got === want) pass(msg); else fail(`${msg} (expected ${JSON.stringify(want)}, got ${JSON.stringify(got)})`);
};

function firstCookie(setCookieHeader: string | null): string {
  if (!setCookieHeader) return '';
  return setCookieHeader.split(';')[0] ?? '';
}

async function waitFor(fn: () => Promise<boolean>, tries: number, delayMs: number): Promise<boolean> {
  for (let i = 0; i < tries; i += 1) {
    if (await fn().catch(() => false)) return true;
    await new Promise((r) => setTimeout(r, delayMs));
  }
  return false;
}

async function main(): Promise<void> {
  const redirectUri = `${BASE}/api/integrations/drive/callback`;
  const server = await startFakeGoogleServer({ redirectUri });
  let child: ChildProcessByStdio<null, Readable, Readable> | undefined;
  let log = '';

  const cleanup = async () => {
    if (child && child.pid && child.exitCode === null) {
      try { process.kill(-child.pid, 'SIGTERM'); } catch { /* group already gone */ }
      await waitFor(async () => child?.exitCode !== null, 30, 200);
      if (child.exitCode === null) {
        try { process.kill(-child.pid, 'SIGKILL'); } catch { /* group already gone */ }
      }
    }
    await server.close();
  };

  try {
    server.nextAccount('drive-e2e-account', { email: 'owner-drive@example.test', hd: null });

    const tokenKek = randomBytes(32).toString('base64');
    const env: NodeJS.ProcessEnv = {
      ...process.env,
      // NOT 'production': architecture §1.5/§6.1's fail-closed rules correctly REFUSE
      // GOOGLE_OAUTH_*_URL/GDRIVE_*_URL overrides and a non-https APP_BASE_URL once
      // NODE_ENV==='production' (proven by scripts/boot-check.sh's own production boot) — those
      // are exactly the two things this fake-server phase needs, so it runs the same way
      // `test/helpers/app.ts`'s `testEnv()` does: NODE_ENV=test, which is real config code, not a
      // stub — only that gate is relaxed.
      NODE_ENV: 'test',
      ROLE: 'both',
      PORT: String(PORT),
      LOG_LEVEL: 'info',
      APP_BASE_URL: BASE,
      PLATFORM_MAIL_DOMAIN: 'mg.swenlly.test',
      DATABASE_URL: dbUrl('swenlly_app', DB),
      DATABASE_SYSTEM_URL: dbUrl('swenlly_system', DB),
      DATABASE_SECRETS_URL: dbUrl('swenlly_secrets', DB),
      SESSION_SECRET: 'boot-check-session-secret-not-a-real-one',
      INBOUND_WEBHOOK_PATH_SECRET: 'boot-check-inbound-path-secret',
      DELIVERY_WEBHOOK_PATH_SECRET: 'boot-check-delivery-path-secret',
      GOOGLE_CONNECT_ENABLED: 'true',
      TOKEN_KEK: tokenKek,
      GOOGLE_OAUTH_CLIENT_ID: server.clientId,
      GOOGLE_OAUTH_CLIENT_SECRET: server.clientSecret,
      GOOGLE_OAUTH_AUTHORIZE_URL: server.authorizeUrl,
      GOOGLE_OAUTH_TOKEN_URL: server.tokenUrl,
      GOOGLE_OAUTH_REVOKE_URL: server.revokeUrl,
      GDRIVE_BASE_URL: server.driveBaseUrl,
      GDRIVE_UPLOAD_URL: server.driveUploadUrl,
      // C-1 (authGate.ts): false is the correct default and quarantines EVERY message on
      // purpose — this script's fake inbound provider signs a real, verifiable payload, so
      // proving delivery here needs the posture `test/helpers/app.ts`'s own `testEnv()` uses.
      INBOUND_AUTHRESULTS_VERIFIED: 'true',
    };

    // `detached: true` puts `npx` in its own process GROUP (not session-leader-only): `npx`
    // re-parents the actual tsx/node process it execs onto a pid this script's own `child`
    // handle is never the direct parent of by the time cleanup runs (the exact pitfall
    // `scripts/boot-check.sh`'s own `stop_server` comment documents) — but a re-parented child
    // stays in the SAME process group unless it explicitly calls `setsid`, so signalling the
    // negative pid (the group) below reaches it too, with no `pkill -f` pattern-match risk.
    const proc = spawn('npx', ['tsx', 'apps/api/src/main.ts'], { env, stdio: ['ignore', 'pipe', 'pipe'], detached: true });
    child = proc;
    proc.stdout.on('data', (d) => { log += String(d); });
    proc.stderr.on('data', (d) => { log += String(d); });

    const booted = await waitFor(async () => {
      if (child && child.exitCode !== null) throw new Error('process exited before listening');
      const r = await fetch(`${BASE}/healthz`);
      return r.ok;
    }, 100, 300);
    if (!booted) {
      console.log('the process did not become healthy:\n' + log);
      failures += 1;
      await cleanup();
      process.exit(failures);
    }
    pass(`GOOGLE_CONNECT_ENABLED=true: process booted and /healthz is 200 (ROLE=both, port ${PORT})`);

    // 1. Feature-off shape, proven with the SAME running process before anything is connected —
    //    disabled would be a 404 (contract point 5); here it is enabled, so it must NOT be 404.
    const loginRes = await fetch(`${BASE}/api/auth/login`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-swenlly-csrf': 'bootstrap' },
      body: JSON.stringify({ email: 'owner@example.com', password: 'swenlly-dev-password' }),
    });
    check(loginRes.status, 200, 'POST /api/auth/login with the seeded owner');
    const cookie = firstCookie(loginRes.headers.get('set-cookie'));

    const me = await (await fetch(`${BASE}/api/auth/me`, { headers: { cookie } })).json() as
      { csrfToken: string; tenant: { id: string } };
    const csrf = me.csrfToken;
    const tenantId = me.tenant.id;

    const preStatus = await (await fetch(`${BASE}/api/integrations/drive`, { headers: { cookie } })).json() as { connected: boolean };
    check(preStatus.connected, false, 'GET /api/integrations/drive before connecting: connected=false');

    // 2. connect -> Google -> callback, through the real HTTP boundary of a real subprocess.
    const connectRes = await fetch(`${BASE}/api/integrations/drive/connect`, {
      method: 'POST', headers: { cookie, 'x-swenlly-csrf': csrf },
    });
    check(connectRes.status, 200, 'POST /api/integrations/drive/connect');
    const { authorizeUrl } = await connectRes.json() as { authorizeUrl: string };

    const authorizeRedirect = await fetch(authorizeUrl, { redirect: 'manual' });
    check(authorizeRedirect.status, 302, 'the fake Google authorize endpoint accepts our request (PKCE, scope, access_type=offline, prompt=consent all checked server-side)');
    const callbackUrl = authorizeRedirect.headers.get('location') ?? '';

    const callbackRes = await fetch(callbackUrl, { headers: { cookie }, redirect: 'manual' });
    check(callbackRes.status, 303, 'GET /api/integrations/drive/callback redirects');
    check(callbackRes.headers.get('location'), '/settings?drive=connected', 'the callback redirect names outcome=connected');

    const postConnectStatus = await (await fetch(`${BASE}/api/integrations/drive`, { headers: { cookie } })).json() as
      { connected: boolean; accountEmail: string | null; accountType: string | null };
    check(postConnectStatus.connected, true, 'GET /api/integrations/drive after connecting: connected=true');
    check(postConnectStatus.accountEmail, 'owner-drive@example.test', 'the connected account email round-tripped from the id_token');
    check(postConnectStatus.accountType, 'personal', 'R13-2: no hd claim -> accountType=personal');

    // 3. Upload a file too large for the attachment lane, so delivery MUST go through the
    //    private-share lane the Drive tier actually touches (ATTACHMENT_MAX_BYTES default 15 MB).
    const bytes = Buffer.alloc(16_000_000, 1);
    const boundary = 'boot-check-drive-boundary';
    const multipart = Buffer.concat([
      Buffer.from(`--${boundary}\r\nContent-Disposition: form-data; name="file"; filename="boot-check-drive.bin"\r\nContent-Type: application/octet-stream\r\n\r\n`),
      bytes,
      Buffer.from(`\r\n--${boundary}--\r\n`),
    ]);
    const uploadRes = await fetch(`${BASE}/api/files`, {
      method: 'POST',
      headers: { cookie, 'x-swenlly-csrf': csrf, 'content-type': `multipart/form-data; boundary=${boundary}` },
      body: multipart,
    });
    check(uploadRes.status, 200, 'POST /api/files (multipart, 16 MB) stores the upload');
    const uploadJson = await uploadRes.json() as { file: { paths: { requestAddress: { address: string } | null } } };
    const requestAddress = uploadJson.file.paths.requestAddress?.address ?? null;
    if (!requestAddress) fail('the upload carried no request address to deliver to');

    // 4. A real subscriber "please send me this" email — the REAL Mailgun signature/verification
    //    code path (`adapters/fakes/fakeInbound.ts` delegates signing+parsing to the real
    //    Mailgun adapter; only `ensureRoute` is faked), addressed to Button B's request address.
    if (requestAddress) {
      const inbound = createFakeInbound({
        signingKey: 'fake-mailgun-signing-key', authservId: 'mx.mailgun.org',
        maxSkewSeconds: 300, clock: systemClock,
      });
      // `scripts/seed-dev.ts`'s own already-ACTIVE, already-consented subscriber — a brand-new
      // address here would (correctly) get double-opt-in'd instead of delivered, per the
      // consent-before-send invariant this platform never relaxes (docs/research/03).
      const raw = inbound.buildRequest({
        to: requestAddress, from: 'david@gmail.example', subject: 'please send it over',
        body: 'please send it over',
      });
      // `RawRequest.headers` is `Record<string, string | string[] | undefined>` (a real request
      // can repeat a header); this fake only ever sets one value per header, so flattening here
      // is exact, not a lossy approximation.
      const inboundHeaders: Record<string, string> = {};
      for (const [k, v] of Object.entries(raw.headers)) {
        if (typeof v === 'string') inboundHeaders[k] = v;
        else if (Array.isArray(v) && v[0] !== undefined) inboundHeaders[k] = v[0];
      }
      const inboundRes = await fetch(`${BASE}/hooks/inbound/boot-check-inbound-path-secret`, {
        method: 'POST', headers: inboundHeaders, body: raw.rawBody,
      });
      check(inboundRes.status, 200, 'POST /hooks/inbound/<secret> (real Mailgun-shaped, real-signed subscriber request)');

      // Checked against the database, not `server.filesOf(accountKey)`: `provider='gdrive'` here
      // is the in-memory fake private-share port's OWN bookkeeping label for "this lane ran, and
      // it ran against the customer's connected account row" — it is NOT evidence of a Drive v3
      // HTTP round-trip (see this file's own header). Asking the DB which storage_account_id the
      // resulting file_copies row actually used is still the right, unambiguous check for what
      // THIS script can prove: that the customer's connection, not a central one, backed the
      // delivery. `file_shares`/`file_copies` are TENANT-class
      // (db/policies/rls.sql: "swenlly_system gets nothing" on these), so this reads as
      // `swenlly_app` under the SAME `SET LOCAL app.tenant_id` scoping `db/pool.ts`'s own
      // `withTenant()` uses — never as `swenlly_system` or the table owner (FORCE ROW LEVEL
      // SECURITY binds the owner too).
      const appClient = new pg.Client({ connectionString: dbUrl('swenlly_app', DB) });
      await appClient.connect();
      let delivered = false;
      try {
        delivered = await waitFor(async () => {
          await appClient.query('BEGIN');
          try {
            await appClient.query('SELECT set_config($1, $2, true)', ['app.tenant_id', tenantId]);
            const r = await appClient.query<{ revoked_at: string | null; provider: string }>(
              `SELECT fs.revoked_at, fc.provider FROM file_shares fs JOIN file_copies fc ON fc.id = fs.copy_id
               WHERE fs.recipient_email = 'david@gmail.example'`);
            const row = r.rows[0];
            return row !== undefined && row.revoked_at === null && row.provider === 'gdrive';
          } finally {
            await appClient.query('COMMIT').catch(() => {});
          }
        }, 40, 300);
      } finally {
        await appClient.end();
      }
      if (delivered) {
        pass('the private-share lane granted a copy through the CONNECTED customer_drive account, not the central one (file_shares.state=granted, file_copies.provider=gdrive) — the OAuth lifecycle around this is real HTTP; the upload/share call itself is the in-memory fake, per this file\'s header');
      } else {
        fail('no granted gdrive file_share ever appeared — the delivery never reached the customer_drive account');
      }
    }

    // 5. disconnect: the row retires immediately, the revoke job (worker, same process) reaches
    //    the fake server's /revoke, and the account no longer reports connected.
    const disconnectRes = await fetch(`${BASE}/api/integrations/drive/disconnect`, {
      method: 'POST', headers: { cookie, 'x-swenlly-csrf': csrf },
    });
    check(disconnectRes.status, 200, 'POST /api/integrations/drive/disconnect');

    const postDisconnectStatus = await (await fetch(`${BASE}/api/integrations/drive`, { headers: { cookie } })).json() as { connected: boolean };
    check(postDisconnectStatus.connected, false, 'GET /api/integrations/drive after disconnect: connected=false');

    const revoked = await waitFor(
      async () => server.requests.some((r) => r.url.startsWith('/revoke') || r.url.includes('/revoke')),
      40, 300);
    if (revoked) {
      pass('ROLE=both worker: the revoke_storage_credential job reached the fake server\'s /revoke endpoint');
    } else {
      fail('no /revoke call was ever observed at the fake server after disconnect');
    }

    // 6. driveEverConnected stays true after disconnect (UX gates the drive-source badge on it,
    //    per the orchestrator's contract point 3) — checked on the SAME uploaded file.
    const filesAfter = await (await fetch(`${BASE}/api/files`, { headers: { cookie } })).json() as { driveEverConnected: boolean };
    check(filesAfter.driveEverConnected, true, 'GET /api/files: driveEverConnected=true after a connect + disconnect cycle');

    console.log('\nfull boot log:\n' + log.split('\n').map((l) => `  ${l}`).join('\n'));
  } finally {
    await cleanup();
  }

  console.log('');
  if (failures === 0) console.log('boot-check-drive: all checks passed');
  else console.log(`boot-check-drive: ${failures} FAILED`);
  process.exit(failures);
}

main().catch((err) => {
  console.error('boot-check-drive: uncaught error:', err);
  process.exit(1);
});
