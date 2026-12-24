// scripts/deploy/check-compose-model.mjs <resolved-compose.json> <env> — structural assertions on the
// RESOLVED compose model (`docker compose config --format json`). Separate from check.sh so the
// rules read as data. Exit 1 with every violated rule listed.
import { readFileSync } from 'node:fs';

const [, , file, env] = process.argv;
const model = JSON.parse(readFileSync(file, 'utf8'));
const svc = model.services ?? {};
const errors = [];
const need = (cond, msg) => { if (!cond) errors.push(msg); };

for (const name of ['caddy', 'postgres', 'migrate', 'web', 'worker', 'backup']) need(svc[name], `service ${name} is missing`);
const published = (s) => (s?.ports ?? []).map((p) => `${p.published}/${p.protocol}`);

// Only caddy is reachable from outside; this is what makes TRUST_PROXY=true correct.
for (const [name, s] of Object.entries(svc)) {
  if (name !== 'caddy') need((s.ports ?? []).length === 0, `${name} publishes ports ${published(s)}: only caddy may`);
}
need(JSON.stringify(published(svc.caddy).sort()) === JSON.stringify(['443/tcp', '80/tcp']), `caddy must publish exactly 80/tcp and 443/tcp (got ${published(svc.caddy)})`);

// Secret segregation. App containers must not receive anything that is not config.ts's.
// The two AWS names are config.ts's own (sending through Amazon SES); the backup container uses the same names for ITS
// store, so what the app must never hold is the backup's values.
const SES_KEYS = ['AWS_ACCESS_KEY_ID', 'AWS_SECRET_ACCESS_KEY'];
const FORBIDDEN_IN_APP = [/^POSTGRES_/, /^DB_OWNER_PASSWORD$/, /^BACKUP_/, /^AWS_(?!ACCESS_KEY_ID$|SECRET_ACCESS_KEY$)/, /^PG(PASSWORD|USER|HOST)$/];
for (const name of ['web', 'worker']) {
  const e = svc[name]?.environment ?? {};
  for (const k of Object.keys(e)) need(!FORBIDDEN_IN_APP.some((re) => re.test(k)), `${name} receives ${k}`);
  for (const k of SES_KEYS) need(!e[k] || e[k] !== svc.backup?.environment?.[k], `${name} receives the backup store's ${k}`);
  need((e.DATABASE_OWNER_URL ?? '') === '', `${name} has a non-blank DATABASE_OWNER_URL`);
  need(e.ROLE === name, `${name} must run ROLE=${name} (got ${e.ROLE})`);
  need(e.NODE_ENV === 'production', `${name}: NODE_ENV must be production in ${env}`);
  need(svc[name]?.depends_on?.migrate?.condition === 'service_completed_successfully', `${name} must wait for migrate to COMPLETE`);
  need(svc[name]?.healthcheck?.test?.includes('scripts/docker-healthcheck.mjs'), `${name} healthcheck must be scripts/docker-healthcheck.mjs`);
  need(svc[name]?.deploy?.resources?.limits?.memory, `${name} has no memory limit`);
  need(svc[name]?.restart === 'unless-stopped', `${name} restart must be unless-stopped`);
}
need(Object.keys(svc.migrate?.environment ?? {}).join() === 'DATABASE_OWNER_URL', `migrate must receive exactly DATABASE_OWNER_URL (got ${Object.keys(svc.migrate?.environment ?? {})})`);
need(svc.migrate?.restart === 'no', 'migrate must be one-shot (restart: no)');
for (const name of ['caddy', 'postgres', 'backup']) {
  need(svc[name]?.restart === 'unless-stopped', `${name} restart must be unless-stopped`);
  need(svc[name]?.deploy?.resources?.limits?.memory, `${name} has no memory limit`);
}
for (const [name, s] of Object.entries(svc)) {
  need(s.logging?.driver === 'json-file' && s.logging?.options?.['max-size'] && s.logging?.options?.['max-file'], `${name}: json-file logging with rotation is required`);
}

// The database lives on the internal-only network and nowhere else.
need(JSON.stringify(Object.keys(svc.postgres?.networks ?? {})) === '["db"]', 'postgres must be on the db network only');
need(model.networks?.db?.internal === true, 'the db network must be internal');
need(svc.postgres?.shm_size, 'postgres needs shm_size');
need(svc.postgres?.volumes?.some((v) => v.target === '/var/lib/postgresql/data' && v.type === 'volume'), 'postgres data must be a named volume');
need(svc.caddy?.volumes?.some((v) => v.target === '/data' && v.type === 'volume'), 'caddy /data (certificates) must be a named volume');

if (errors.length) { console.error(`compose model (${env}):\n  - ${errors.join('\n  - ')}`); process.exit(1); }
