/**
 * apps/api/test/unit/deploy-env.test.ts — the Hetzner deploy files (FD-2, deploy/hetzner/) cannot
 * drift from the code they configure.
 *
 * Pure file/module checks (no database, no docker): `scripts/deploy/check.sh` runs this and adds
 * the docker-compose-config assertions where a docker CLI exists. Each rule below is one that was
 * made to FAIL once on purpose before being trusted (CLAUDE.md §3) — see docs/design/16-deploy.md §9.
 */
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { randomBytes } from 'node:crypto';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { envSchema, parseConfig } from '../../src/config.ts';
import {
  DEPLOY_ENVS, GENERATED_SECRET_KEYS, COMPOSE_ENTRIES, deployFileNames, renderDeployApp, renderDeployCompose,
} from '../../../../scripts/env-example.ts';

const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), '../../../..');
const deployDir = join(repoRoot, 'deploy', 'hetzner');
const read = (p: string) => readFileSync(p, 'utf8');
const schemaKeys = Object.keys(envSchema.shape);

/** KEY=value lines of an env file (comments and blanks ignored); duplicate keys are a bug. */
function parseEnv(text: string): Record<string, string> {
  const out: Record<string, string> = {};
  for (const line of text.split('\n')) {
    const m = /^([A-Z][A-Z0-9_]*)=(.*)$/.exec(line);
    if (!m) continue;
    assert.ok(!(m[1]! in out), `duplicate key ${m[1]}`);
    out[m[1]!] = m[2]!;
  }
  return out;
}

describe('deploy env examples vs config.ts', () => {
  for (const env of DEPLOY_ENVS) {
    const files = deployFileNames(env);

    it(`${env}: the checked-in app example is exactly what the generator produces`, () => {
      assert.equal(read(files.app), renderDeployApp(env),
        `${files.app} is stale: run \`npx tsx scripts/env-example.ts\` and commit the result`);
      assert.equal(read(files.compose), renderDeployCompose(env),
        `${files.compose} is stale: run \`npx tsx scripts/env-example.ts\` and commit the result`);
    });

    it(`${env}: EVERY variable config.ts reads is present in the checked-in file (and nothing else is)`, () => {
      // Reads the file on disk, not the generator, so a hand-edit that deletes a line fails too.
      const text = read(files.app);
      const keys = Object.keys(parseEnv(text));
      const missing = schemaKeys.filter((k) => !keys.includes(k));
      assert.deepEqual(missing, [], `${files.app} is missing config.ts variable(s): ${missing.join(', ')}`);
      const extra = keys.filter((k) => !schemaKeys.includes(k));
      assert.deepEqual(extra, [], `${files.app} carries non-config.ts variable(s) (they belong in the compose env file): ${extra.join(', ')}`);
    });

    it(`${env}: compose-only secrets never appear in the app file (web/worker receive that file)`, () => {
      const app = parseEnv(read(files.app));
      for (const k of COMPOSE_ENTRIES.map((e) => e.key)) assert.ok(!(k in app), `${k} leaked into the app env file`);
      assert.equal(app['DATABASE_OWNER_URL'], '', 'DATABASE_OWNER_URL must be blank in the app file: only the migrate container holds the owner credential');
    });

    it(`${env}: with secrets filled in, the file BOOTS under every production interlock`, () => {
      const app = parseEnv(read(files.app));
      const filled: Record<string, string> = {};
      for (const [k, v] of Object.entries(app)) {
        if (v !== 'replace-me') { filled[k] = v; continue; }
        filled[k] = (GENERATED_SECRET_KEYS as readonly string[]).includes(k)
          ? (k === 'TOKEN_KEK' ? randomBytes(32).toString('base64')
            : k === 'CONTACT_HMAC_KEYS' ? JSON.stringify({ k1: randomBytes(32).toString('base64') })
            : randomBytes(32).toString('hex'))
          : `real-${k.toLowerCase()}`;
      }
      // URLs carry the placeholder password; give them a real-shaped one.
      for (const k of ['DATABASE_URL', 'DATABASE_SYSTEM_URL', 'DATABASE_SECRETS_URL']) {
        filled[k] = filled[k]!.replace(':replace-me@', ':abcdef0123456789abcdef0123456789@');
      }
      const config = parseConfig(filled);
      assert.equal(config.env, 'production');
      assert.deepEqual(
        [config.providers.inbound, config.providers.outbound, config.providers.privateShare, config.providers.publicLink, config.providers.blob],
        ['mailgun', 'brevo', 'gdrive', 'zoho', 's3']);
      assert.equal(config.inbound.authresultsVerified, false, 'the interlock must ship OFF');
      assert.equal(config.driveConnect.enabled, false, 'GOOGLE_CONNECT_ENABLED must ship OFF');
      assert.equal(config.trustProxy, true);
      assert.equal(config.blobS3.forcePathStyle, true);
      assert.equal(config.providers.scenario, null);
      assert.ok(config.appBaseUrl.startsWith('https://'));
    });

    it(`${env}: the same file with the placeholder secrets LEFT IN is not mistaken for a bootable config by the deploy guard`, () => {
      // config.ts accepts `replace-me` (present and non-empty), which is exactly why lib.sh's
      // assert_no_placeholders exists. Assert the guard's trigger text is what the file carries.
      assert.match(read(files.app), /=replace-me$/m);
      assert.match(read(files.compose), /=replace-me$/m);
    });
  }

  describe('the assistant (FT-2 Phase 4, doc 20 section 8): ships OFF, and the file cannot be flipped on into a lie', () => {
    const ASSISTANT_KEYS = schemaKeys.filter((k) => k.startsWith('ASSISTANT_') || k.startsWith('OPENAI_') || k === 'PROVIDER_LLM' || k === 'DATABASE_ASSISTANT_URL' || k === 'DATABASE_ASSISTANT_POOL_MAX');
    // Fills the placeholders the way an operator would, as the BOOTS test above does.
    const filled = (env: (typeof DEPLOY_ENVS)[number]): Record<string, string> => {
      const out: Record<string, string> = {};
      for (const [k, v] of Object.entries(parseEnv(read(deployFileNames(env).app)))) {
        out[k] = v !== 'replace-me' ? v : k === 'TOKEN_KEK' ? randomBytes(32).toString('base64')
          : k === 'CONTACT_HMAC_KEYS' ? JSON.stringify({ k1: randomBytes(32).toString('base64') })
          : (GENERATED_SECRET_KEYS as readonly string[]).includes(k) ? randomBytes(32).toString('hex') : `real-${k.toLowerCase()}`;
      }
      for (const k of ['DATABASE_URL', 'DATABASE_SYSTEM_URL', 'DATABASE_SECRETS_URL', 'DATABASE_ASSISTANT_URL']) out[k] = out[k]!.replace(':replace-me@', ':abcdef0123456789abcdef0123456789@').replace(':real-', ':');
      return out;
    };

    for (const env of DEPLOY_ENVS) {
      it(`${env}: every assistant variable config.ts reads is in the file, and the file ships the assistant OFF on the fake provider`, () => {
        const app = parseEnv(read(deployFileNames(env).app));
        assert.ok(ASSISTANT_KEYS.length >= 20, 'the filter found the assistant variables');
        assert.deepEqual(ASSISTANT_KEYS.filter((k) => !(k in app)), []);
        assert.equal(app['ASSISTANT_ENABLED'], 'false'); assert.equal(app['PROVIDER_LLM'], 'fake'); assert.equal(app['ASSISTANT_PROVIDER_ZDR'], 'false');
        assert.equal(app['OPENAI_BASE_URL'], 'https://api.openai.com/v1', 'the US project (founder F-G); the key is sent to this host');
        for (const k of ['OPENAI_CUSTOM_HEADERS', 'OPENAI_ADMIN_KEY']) assert.ok(!(k in app), `${k} must never be in the env file: the SDK reads it and config refuses it`);
      });

      it(`${env}: turning ASSISTANT_ENABLED on without moving to the openai provider refuses the boot (the fake would answer real owners)`, () => {
        assert.throws(() => parseConfig({ ...filled(env), ASSISTANT_ENABLED: 'true' }), /PROVIDER_LLM=fake on a live deployment/);
      });

      it(`${env}: the documented enable path (openai, the project key, a provider-id key set) boots`, () => {
        const c = parseConfig({
          ...filled(env), ASSISTANT_ENABLED: 'true', PROVIDER_LLM: 'openai', OPENAI_API_KEY: 'sk-real', OPENAI_PROJECT_ID: 'proj_real',
          ASSISTANT_PROVIDER_ID_KEYS: JSON.stringify({ k1: randomBytes(32).toString('base64') }), OPERATOR_ALERT_EMAIL: 'ops@swenlly.example' });
        assert.equal(c.assistant.enabled, true); assert.equal(c.providers.llm, 'openai');
      });
    }
  });

  it('staging and production never share a bucket, host or mail domain', () => {
    const [s, p] = DEPLOY_ENVS.map((e) => parseEnv(read(deployFileNames(e).app)));
    const [sc, pc] = DEPLOY_ENVS.map((e) => parseEnv(read(deployFileNames(e).compose)));
    for (const k of ['APP_BASE_URL', 'PLATFORM_MAIL_DOMAIN', 'BLOB_S3_BUCKET']) assert.notEqual(s![k], p![k], `${k} is identical across environments`);
    for (const k of ['APP_HOST', 'BACKUP_S3_BUCKET', 'BACKUP_S3_PREFIX']) assert.notEqual(sc![k], pc![k], `${k} is identical across environments`);
  });

  it('per environment: APP_HOST is the host of APP_BASE_URL, role URLs name DB_NAME, blob and backup buckets differ', () => {
    for (const env of DEPLOY_ENVS) {
      const app = parseEnv(read(deployFileNames(env).app));
      const comp = parseEnv(read(deployFileNames(env).compose));
      assert.equal(new URL(app['APP_BASE_URL']!).host, comp['APP_HOST']);
      for (const k of ['DATABASE_URL', 'DATABASE_SYSTEM_URL', 'DATABASE_SECRETS_URL']) {
        assert.match(app[k]!, new RegExp(`@postgres:5432/${comp['DB_NAME']}$`), `${env} ${k}`);
      }
      assert.notEqual(app['BLOB_S3_BUCKET'], comp['BACKUP_S3_BUCKET'], 'the canonical-bytes bucket and the backup bucket must differ');
    }
  });
});

describe('compose and Caddyfile references', () => {
  const composeFiles = ['docker-compose.yml', 'docker-compose.staging.yml', 'docker-compose.production.yml'].map((f) => join(deployDir, f));
  const composeKeys = COMPOSE_ENTRIES.map((e) => e.key);
  // Variables the compose file reads but that a default makes optional (set by restore.sh only).
  const OPTIONAL = new Set(['MIGRATE_DB_NAME']);

  it('every ${VAR} in the compose files is defined in the compose env example (or is a declared optional)', () => {
    for (const file of composeFiles) {
      const text = read(file).split('\n').filter((l) => !l.trim().startsWith('#')).join('\n');
      const names = new Set([...text.matchAll(/\$\{([A-Z][A-Z0-9_]*)/g)].map((m) => m[1]!));
      for (const n of names) assert.ok(composeKeys.includes(n) || OPTIONAL.has(n), `${file} references \${${n}}, which the compose env example does not define`);
    }
  });

  it('every {$VAR} in the Caddyfile is passed to the caddy service by docker-compose.yml', () => {
    const caddy = read(join(deployDir, 'Caddyfile')).split('\n').filter((l) => !l.trim().startsWith('#')).join('\n');
    const names = new Set([...caddy.matchAll(/\{\$([A-Z][A-Z0-9_]*)\}/g)].map((m) => m[1]!));
    assert.deepEqual([...names].sort(), ['ACME_EMAIL', 'APP_HOST']);
    const compose = read(composeFiles[0]!);
    const caddyService = /\n  caddy:\n([\s\S]*?)\n  postgres:/.exec(compose)![1]!;
    for (const n of names) assert.match(caddyService, new RegExp(`\\n      ${n}: `), `caddy service does not receive ${n}`);
  });

  it('the Caddyfile does not duplicate headers the app already sets (apps/api/src/http/server.ts)', () => {
    const body = read(join(deployDir, 'Caddyfile')).split('\n').filter((l) => !l.trim().startsWith('#')).join('\n');
    for (const h of ['Content-Security-Policy', 'X-Frame-Options', 'Strict-Transport-Security', 'Referrer-Policy', 'X-Content-Type-Options']) {
      assert.ok(!new RegExp(h, 'i').test(body), `Caddyfile sets ${h}, which helmet already sets: two sources for one header`);
    }
    // ...and the app really does set them, so the comment's claim stays true.
    const server = read(join(repoRoot, 'apps/api/src/http/server.ts'));
    for (const needle of ['contentSecurityPolicy', 'xFrameOptions', 'referrerPolicy', 'strictTransportSecurity']) assert.ok(server.includes(needle), `server.ts no longer sets ${needle}: revisit the Caddyfile`);
  });

  it('the access log redacts the secret webhook path segment', () => {
    const body = read(join(deployDir, 'Caddyfile'));
    assert.match(body, /request>uri regexp `\^\(\/hooks\//);
  });

  it('web is never published and TRUST_PROXY=true is only used with Caddy as the sole ingress', () => {
    const compose = read(composeFiles[0]!);
    const web = /\n  web:\n([\s\S]*?)\n  worker:/.exec(compose)![1]!;
    assert.ok(!/\n    ports:/.test(web), 'web must not publish ports');
    assert.match(read(deployFileNames('staging').app), /^TRUST_PROXY=true$/m);
  });
});

describe('mirrors and scripts', () => {
  const norm = (s: string) => s.replace(/\\\n/g, ' ').replace(/\s+/g, ' ').trim();

  it('first-boot.sh grants exactly what db-up.sh create_db_if_missing grants (incl. swenlly_secrets, O-1)', () => {
    const grants = (text: string) => [...text.matchAll(/-c "((?:REVOKE|GRANT)[^"]*(?:\\"[^"]*)*;)"/g)]
      .map((m) => norm(m[1]!).replace(/\$\{?name\}?|\$\{?DB_NAME\}?/g, '<db>'));
    const dbUp = grants(read(join(repoRoot, 'scripts/db-up.sh')));
    const firstBoot = grants(read(join(repoRoot, 'scripts/deploy/first-boot.sh')));
    assert.equal(dbUp.length, 4, 'db-up.sh grant block changed shape: update this test and first-boot.sh together');
    assert.deepEqual(firstBoot, dbUp);
    assert.ok(firstBoot.some((g) => g.includes('swenlly_secrets') && g.startsWith('GRANT USAGE ON SCHEMA public')));
  });

  it('first-boot.sh and restore.sh apply roles.sql and never test-roles.sql', () => {
    for (const f of ['first-boot.sh', 'restore.sh']) {
      const body = read(join(repoRoot, 'scripts/deploy', f)).split('\n').filter((l) => !l.trim().startsWith('#')).join('\n');
      assert.match(body, /db\/roles\/roles\.sql/);
      assert.ok(!/(<|-f)\s*\S*test-roles/.test(body), `${f} must not apply test-roles.sql`);
    }
  });

  it('gen-secrets.sh generates every key in GENERATED_SECRET_KEYS', () => {
    const body = read(join(repoRoot, 'scripts/deploy/gen-secrets.sh'));
    for (const k of GENERATED_SECRET_KEYS) assert.match(body, new RegExp(`fill "\\$APP_ENV_FILE" ${k}\\b`), `${k} is not generated by gen-secrets.sh`);
  });

  it('every deploy shell script fails fast (set -e... pipefail), except the documented loop/health scripts', () => {
    const LOOSE = new Set(['backup-loop.sh', 'backup-health.sh', 'lib.sh']);
    for (const f of readdirSync(join(repoRoot, 'scripts/deploy')).filter((n) => n.endsWith('.sh'))) {
      if (LOOSE.has(f)) continue;
      assert.match(read(join(repoRoot, 'scripts/deploy', f)), /^set -euo pipefail$/m, `${f} must set -euo pipefail`);
    }
  });

  it('no deploy script carries an inline secret or a hard-coded password', () => {
    for (const f of readdirSync(join(repoRoot, 'scripts/deploy'))) {
      const body = read(join(repoRoot, 'scripts/deploy', f));
      assert.ok(!/(PASSWORD|SECRET|PASSPHRASE|TOKEN)=['"]?[A-Za-z0-9+/]{20,}/.test(body), `${f} looks like it embeds a secret`);
    }
  });
});
