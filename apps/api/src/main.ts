/**
 * apps/api/src/main.ts — the process entry point (architecture §7.4).
 *
 *   loadConfig()  →  buildPorts()  →  createApp()  →  ROLE decides what starts
 *
 * `loadConfig` throws on a missing secret or an inconsistent provider mode, and this file does
 * not catch it: the process must REFUSE TO START rather than run with a half-configured
 * provider. A live Mailgun with an empty signing key would verify nothing and accept everything,
 * which is precisely the failure the fail-fast rule exists to prevent.
 */
import { loadConfig } from './config.ts';
import { buildDriveIntegrationPorts, buildPorts } from './composition.ts';
import { createApp } from './app.ts';
import { createDb } from './db/pool.ts';
import { systemClock } from './lib/clock.ts';
import { createLogger } from './lib/logger.ts';
import { dbConfigFromConfig } from './db/fromConfig.ts';
import { ConfigError } from './lib/errors.ts';
import { createDriveTokenProvider } from './domain/integrations/driveCredentials.ts';

async function main(): Promise<void> {
  let config;
  try {
    config = loadConfig();
  } catch (err) {
    // Before config exists there is no configured logger, so this one line goes to stderr raw.
    process.stderr.write(`${err instanceof ConfigError ? err.message : String(err)}\n`);
    process.exit(78);   // EX_CONFIG
    return;
  }

  const logger = createLogger({ level: config.logLevel, base: { role: config.role, env: config.env } });
  // S-3: non-fatal boot-time observations (e.g. no operator alerting configured in production) —
  // logged loudly, never a reason to refuse to start. See config.ts's `productionWarnings`.
  for (const warning of config.warnings) logger.warn({ warning }, 'config.warning');
  const clock = systemClock;
  let db;
  try {
    db = createDb(dbConfigFromConfig(config, clock));
  } catch (err) {
    if (!(err instanceof ConfigError)) throw err;
    process.stderr.write(`${err.message}\n`);
    process.exit(78);   // EX_CONFIG
    return;
  }

  // architecture §2.1's credential resolver seam, built HERE (not inside composition.ts, which
  // may not import domain/** — see `buildDriveIntegrationPorts`'s own doc comment) and handed to
  // `buildPorts` as a plain function value.
  const driveIntegration = buildDriveIntegrationPorts(config);
  const driveAccessTokenProvider = config.driveConnect.enabled
    ? createDriveTokenProvider({
        db, clock, logger, kms: driveIntegration.kms, oauth: driveIntegration.driveOAuth,
        central: config.google.refreshToken ? { refreshToken: config.google.refreshToken } : null,
      })
    : undefined;
  const ports = buildPorts({
    config, clock, kms: driveIntegration.kms, driveOAuth: driveIntegration.driveOAuth,
    ...(driveAccessTokenProvider ? { driveAccessTokenProvider } : {}),
  });
  const app = createApp({ config, db, ports, clock, logger });

  logger.info({
    providers: config.providers, lanes: config.lanes,
  }, 'boot');

  try {
    await app.listen({
      // The boot preflight was deferred (database unreachable at boot) and its retry then ran and FAILED.
      onFatal: (err) => {
        process.stderr.write(`${err instanceof ConfigError ? err.message : String(err)}\n`);
        void app.close().catch(() => {}).finally(() => process.exit(err instanceof ConfigError ? 78 : 1));
      },
    });
  } catch (err) {
    // A failed provider preflight (R20-3) is a configuration refusal, like loadConfig's: say why, exit 78.
    if (err instanceof ConfigError) {
      process.stderr.write(`${err.message}\n`);
      await app.close().catch(() => {});
      process.exit(78);   // EX_CONFIG
      return;
    }
    throw err;
  }

  const shutdown = (signal: string) => {
    logger.info({ signal }, 'shutdown');
    app.close().then(() => process.exit(0), () => process.exit(1));
  };
  process.on('SIGTERM', () => shutdown('SIGTERM'));
  process.on('SIGINT', () => shutdown('SIGINT'));
}

await main();
