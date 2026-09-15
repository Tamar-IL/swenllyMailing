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
}): Promise<DriveTestApp> {
  const ctx = await createTestDatabase(options.label);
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
    const driveAccessTokenProvider = createDriveTokenProvider({
      db: ctx.db, clock, kms: driveIntegration.kms, oauth: driveIntegration.driveOAuth, central: null,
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
