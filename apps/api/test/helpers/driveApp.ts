/**
 * apps/api/test/helpers/driveApp.ts — a full app, wired for the Drive connection tier end to end
 * against `test/helpers/fakeGoogleServer.ts`.
 *
 * `config.providers.privateShare` stays `'fake'` (§7.4's "NODE_ENV=test rejects every live
 * provider" would refuse `'gdrive'` outright — `test/contract/blob-store.contract.test.ts`'s own
 * precedent for the identical tension with S3). The REAL gdrive adapter and the REAL OAuth client
 * are constructed directly and substituted into `ports` AFTER `buildPorts` returns — proving
 * architecture §6.1's "the real adapter runs against the fake server" at the full route/app
 * level, not only in the adapter-level contract test.
 */
import { randomBytes } from 'node:crypto';
import { parseConfig, type Config } from '../../src/config.ts';
import { createApp, type App } from '../../src/app.ts';
import { buildDriveIntegrationPorts, buildPorts } from '../../src/composition.ts';
import { createGDrivePrivateShare } from '../../src/adapters/gdrive/privateShare.ts';
import { createDriveTokenProvider } from '../../src/domain/integrations/driveCredentials.ts';
import { systemClock, type Clock } from '../../src/lib/clock.ts';
import { silentLogger } from '../../src/lib/logger.ts';
import { baseScenario } from '../../src/adapters/fakes/scenarios.ts';
import { createTestDatabase, url } from './db.ts';
import { testEnv, type TestApp } from './app.ts';
import { startFakeGoogleServer, type FakeGoogleServer } from './fakeGoogleServer.ts';
import type { Db } from '../../src/db/pool.ts';

export const DRIVE_REDIRECT_URI = 'https://app.swenlly.test/api/integrations/drive/callback';

export type DriveTestApp = TestApp & { server: FakeGoogleServer; driveConfig: Config };

export async function createDriveTestApp(options: {
  label: string; clock?: Clock; env?: Record<string, string>;
  /**
   * QA gate finding (`docs/review/34-qa-drive.md` §4, "Coverage gap in the test infrastructure
   * itself"): this helper used to hard-code `central: null`, so no committed acceptance test —
   * including the engineer's own A5 test — could ever exercise a SUCCESSFUL delivery through the
   * central account with the real gdrive adapter; any such attempt threw `AuthError: no central
   * Google account is configured` before it reached the network. A real central fake account is
   * now seeded by default (via `fakeGoogleServer.ts`'s own `seedAccount`, the exact mechanism the
   * QA report's own patched harness used to produce its "resolver is correct" finding), so the
   * §3.4 fallback is finally testable end to end. Pass `central: false` for the rare test that
   * deliberately wants "no central Google account configured" as its own fixture.
   */
  central?: false | {
    accountKey?: string; email?: string;
    /**
     * RT6-04 (`docs/review/35-red-team-drive-pass2.md`, R15-4 `docs/design/13-…md` Round 15): the
     * default seed above is deliberately `exemptFromAccountScenarios: true` — a blanket
     * `storageQuotaExceeded: true` scenario models "the CUSTOMER's Drive is full" and must not
     * ALSO break the platform's own central fallback account. The consequence, unaddressed until
     * this option existed: the one account every committed Drive test falls back to was
     * STRUCTURALLY UNABLE TO FAIL — "a gate that has never been observed to fail has not been
     * tested" (CLAUDE.md §3). Set this to make the seeded central account itself fail with the
     * named condition, targeted at its OWN key (`fakeGoogleServer.ts`'s scoped-array form honours
     * this regardless of the exemption above — that mechanism already existed; this is the
     * supported, named way to reach it without a test having to know the internal default key).
     */
    failWith?: 'storageQuotaExceeded';
  };
}): Promise<DriveTestApp> {
  const ctx = await createTestDatabase(options.label, options.clock);
  const server = await startFakeGoogleServer({ redirectUri: DRIVE_REDIRECT_URI });
  try {
    const clock = options.clock ?? systemClock;
    const tokenKek = randomBytes(32).toString('base64');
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
      ...(options.env ?? {}),
    }));

    const scenario = baseScenario('default');
    const driveIntegration = buildDriveIntegrationPorts(config);
    const centralAccountKey = options.central !== false ? (options.central?.accountKey ?? 'central-platform-account') : null;
    const central = options.central === false ? null : server.seedAccount(
      centralAccountKey!,
      {
        email: options.central?.email ?? 'platform@central.example',
        // The platform's own central account is a DIFFERENT Google account from whichever
        // customer a test connects — a scenario modelling "this customer's Drive is full"
        // (`storageQuotaExceeded: true`) must not also break the platform's own fallback, or the
        // §3.4 fallback this default exists to make testable would be untestable in the one case
        // it matters most (see `fakeGoogleServer.ts`'s own doc comment on this option).
        exemptFromAccountScenarios: true,
      },
    );
    // RT6-04: the named escape hatch — see the `failWith` doc comment above. Applied AFTER the
    // seed above so it targets this exact account's key, not the blanket scenario the exemption
    // guards against.
    if (central && options.central !== false && options.central?.failWith === 'storageQuotaExceeded') {
      server.setScenario({ storageQuotaExceeded: [centralAccountKey!] });
    }
    const driveAccessTokenProvider = createDriveTokenProvider({
      db: ctx.db, clock, kms: driveIntegration.kms, oauth: driveIntegration.driveOAuth, central,
    });
    const ports = buildPorts({
      config, clock, scenario, kms: driveIntegration.kms, driveOAuth: driveIntegration.driveOAuth,
    });
    // Substitute the REAL gdrive adapter for the fake `PROVIDER_PRIVATE_SHARE=fake` one that
    // `buildPorts` just built — see this file's own header for why config stays 'fake'.
    const realPrivateShare = createGDrivePrivateShare({
      clientId: null, clientSecret: null, refreshToken: null,
      readBlob: (ref) => ports.blobStore.get(ref),
      baseUrl: server.driveBaseUrl, uploadUrl: server.driveUploadUrl,
      getAccessToken: driveAccessTokenProvider,
    });
    const finalPorts = { ...ports, privateShare: realPrivateShare };

    const app: App = createApp({ config, db: ctx.db, ports: finalPorts, clock, logger: silentLogger() });

    return {
      app, db: ctx.db, database: ctx.database, config, clock, logs: [],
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

export type { Db };
