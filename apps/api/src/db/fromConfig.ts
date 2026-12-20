/**
 * apps/api/src/db/fromConfig.ts — the one place `config.db` becomes the pool's `DbConfig`.
 *
 * Extracted because main.ts once listed the fields by hand and left `assistantUrl` / `assistantPoolMax` out: config demanded the
 * assistant login, the pool understood it, and nothing connected the two until the first real turn threw. `ownerUrl` is
 * deliberately NOT carried: it is the migrate container's credential (scripts/migrate.ts reads the env var itself) and the running
 * app must never hold it (deploy checks require it blank in the app env).
 */
import type { Config } from '../config.ts';
import { ConfigError } from '../lib/errors.ts';
import type { Clock } from '../lib/clock.ts';
import type { DbConfig } from './pool.ts';

export function dbConfigFromConfig(config: Config, clock?: Clock): DbConfig {
  const { db } = config;
  const out: DbConfig = {
    appUrl: db.appUrl, systemUrl: db.systemUrl,
    ...(db.secretsUrl ? { secretsUrl: db.secretsUrl } : {}),
    ...(db.assistantUrl ? { assistantUrl: db.assistantUrl, assistantPoolMax: db.assistantPoolMax } : {}),
    ...(clock ? { clock } : {}),
  };
  // Fail closed (exit 78 in main.ts): an enabled assistant with no assistant pool would throw on its first turn.
  if (config.assistant.enabled && !out.assistantUrl) {
    throw new ConfigError('ASSISTANT_ENABLED=true but no assistant database login reached the pool (DATABASE_ASSISTANT_URL)');
  }
  return out;
}
