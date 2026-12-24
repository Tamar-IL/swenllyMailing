/**
 * scripts/deploy/release.sh, run for real in a copy of the deploy files with `docker`, `curl` and `sleep` replaced by stubs
 * that write down what was asked. What is proven: in which order things are stopped, dumped, migrated and started, and that
 * the old image is never started again on a schema it cannot live with. That docker does what it is told is not proven here.
 */
import { describe, it, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { chmodSync, cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const repo = resolve(dirname(fileURLToPath(import.meta.url)), '../../../..');
const OLD = 'v1.0.0', NEW = 'v1.1.0', DUMP = 'swenlly-swenlly-20261224T010000Z.dump.enc';

/** `$BOX` holds the state: what is pending, what runs, and which step should fail. Each call is one line in `log`. */
const DOCKER = `#!/usr/bin/env bash
all="$*"; tag="$(sed -n 's/^IMAGE_TAG=//p' "$BOX/deploy/hetzner/env/staging.compose.env")"
fails() { [ -f "$BOX/fail-$1" ]; }
say() { echo "$1" >> "$BOX/log"; }
case "$all" in
  *"backup.sh backup run"*) say backup; fails backup && exit 1; [ -f "$BOX/quiet-backup" ] || echo "2026-12-24T01:00:00Z backup: OK ${DUMP} (kept newest 14 of 3)";;
  *"--pending-stop-first"*) case "$all" in *"--status --pending-stop-first"*) ;; *) say MIGRATED-BY-ACCIDENT;; esac
    n=$(( $(cat "$BOX/asked" 2>/dev/null || echo 0) + 1 )); echo $n > "$BOX/asked"
    { fails ask || { fails ask-again && [ $n -gt 1 ]; }; } && exit 1; [ -f "$BOX/old-image" ] && { echo "applied  0001_x.sql"; exit 0; }
    sed 's/^/STOP-FIRST /' "$BOX/pending"; echo CHECKED;;
  *" run --rm -T migrate") say "migrate $tag"; if [ -f "$BOX/fail-migrate-after" ]; then : > "$BOX/pending"; exit 1; fi; fails migrate && exit 1; : > "$BOX/pending";;
  *" stop web worker") say stop; fails stop && exit 1; [ -f "$BOX/wont-stop" ] || rm -f "$BOX/up-web" "$BOX/up-worker";;
  *" pull web") say "pull $tag"; fails pull && exit 1;;
  *" up -d --no-deps web worker") say "up $tag web worker"; touch "$BOX/up-web" "$BOX/up-worker";;
  *" up -d --no-deps web") say "up $tag web"; touch "$BOX/up-web";;
  *" up -d --no-deps worker") say "up $tag worker"; touch "$BOX/up-worker";;
  *" ps --status running -q web worker") for s in web worker; do [ -f "$BOX/up-$s" ] && echo "$s"; done;;
  *" ps -q "*) echo "\${all##* }";;
  "inspect "*) fails "health-$tag" && { echo gone; exit 0; }; echo healthy;;
esac
exit 0
`;

type Box = { dir: string; run: (...args: string[]) => { code: number; out: string }; log: () => string[]; flag: (name: string, on?: boolean) => void; pending: (names: string[]) => void; state: (name: string) => string | null; tag: () => string };
let root: string; let n = 0;
before(() => { root = mkdtempSync(join(tmpdir(), 'swenlly-release-')); });
after(() => rmSync(root, { recursive: true, force: true }));

function box(pending: string[]): Box {
  const dir = join(root, `b${++n}`), env = join(dir, 'deploy/hetzner/env'), bin = join(dir, 'bin');
  mkdirSync(env, { recursive: true }); mkdirSync(bin); mkdirSync(join(dir, 'deploy/hetzner/.state'));
  cpSync(join(repo, 'scripts/deploy'), join(dir, 'scripts/deploy'), { recursive: true });
  const secret = 'a'.repeat(24);
  writeFileSync(join(env, 'staging.env'), ['app', 'system', 'secrets'].map((r) => `DATABASE_${{ app: '', system: 'SYSTEM_', secrets: 'SECRETS_' }[r]}URL=postgres://swenlly_${r}:${secret}@postgres:5432/swenlly`).join('\n')
    + '\nDATABASE_OWNER_URL=\nAPP_BASE_URL=https://staging.example.test\nNODE_ENV=production\nPROVIDER_SCENARIO=\n');
  writeFileSync(join(env, 'staging.compose.env'), `APP_HOST=staging.example.test\nIMAGE=x\nIMAGE_TAG=${OLD}\nDB_NAME=swenlly\nPOSTGRES_PASSWORD=${secret}\nDB_OWNER_PASSWORD=${secret}\n`);
  for (const f of ['staging.env', 'staging.compose.env']) chmodSync(join(env, f), 0o600);
  const file = (name: string): string => join(dir, name);
  for (const [name, body] of [['docker', DOCKER], ['curl', '#!/usr/bin/env bash\n[ ! -f "$BOX/fail-public" ]\n'], ['sleep', '#!/usr/bin/env bash\n'], ['git', '#!/usr/bin/env bash\nexit 1\n']] as const) { writeFileSync(join(bin, name), body); chmodSync(join(bin, name), 0o755); }
  const flag = (name: string, on = true): void => { if (on) writeFileSync(file(name), ''); else rmSync(file(name), { force: true }); };
  const set = (names: string[]): void => writeFileSync(file('pending'), names.map((x) => `${x}\n`).join(''));
  set(pending); flag('up-web'); flag('up-worker'); writeFileSync(file('log'), '');
  return {
    dir, flag, pending: set,
    run: (...args) => { rmSync(file('asked'), { force: true }); writeFileSync(file('log'), '');
      const r = spawnSync('bash', [join(dir, 'scripts/deploy/release.sh'), 'staging', ...args], { encoding: 'utf8', env: { PATH: `${bin}:${process.env['PATH'] ?? ''}`, BOX: dir, HOME: dir } });
      return { code: r.status ?? -1, out: r.stdout + r.stderr }; },
    log: () => readFileSync(file('log'), 'utf8').split('\n').filter((x) => x !== ''),
    state: (name) => { const p = join(dir, 'deploy/hetzner/.state', `staging.${name}`); return existsSync(p) ? readFileSync(p, 'utf8').trim() : null; },
    tag: () => /^IMAGE_TAG=(.*)$/m.exec(readFileSync(join(env, 'staging.compose.env'), 'utf8'))![1]!,
  };
}
const TWO = ['0351_email_design.sql', '0386_automation_flows.sql'];
/** The old release was started, in any way. */
const oldStarted = (b: Box): boolean => b.log().some((x) => x.startsWith(`up ${OLD}`));
/** What the operator is told must be everything, in order, with the real names. */
const saysHow = (b: Box, out: string): void => {
  const steps = [`git checkout ${OLD}`, `s/^IMAGE_TAG=.*/IMAGE_TAG=${OLD}/`, `scripts/deploy/restore.sh staging --from ${DUMP} --promote`, `${OLD} > ${join(b.dir, 'deploy/hetzner/.state/staging.current_tag')}`, `rm -f ${join(b.dir, 'deploy/hetzner/.state/staging.no_way_back')}`];
  let from = 0; for (const s of steps) { const i = out.indexOf(s, from); assert.ok(i >= 0, `missing or out of order: ${s}\n${out}`); from = i; }
};

describe('release.sh: an ordinary release', () => {
  it('migrates while the old release serves, and restores it when the new one is not healthy', () => {
    const b = box([]); assert.equal(b.run(NEW).code, 0);
    assert.deepEqual(b.log(), [`pull ${NEW}`, 'backup', `migrate ${NEW}`, `up ${NEW} web`, `up ${NEW} worker`]); assert.equal(b.state('previous_tag'), OLD); assert.equal(b.state('current_tag'), NEW);
    assert.equal(b.run('--rollback').code, 0); assert.deepEqual(b.log(), [`pull ${OLD}`, `up ${OLD} web`, `up ${OLD} worker`]);
    for (const why of [`fail-health-${NEW}`, 'fail-public']) { const c = box([]); c.flag(why); const r = c.run(NEW); assert.equal(r.code, 1); assert.match(r.out, /was restored/); assert.equal(c.log().at(-1), `up ${OLD} web worker`); assert.equal(c.tag(), OLD); }
  });
  it('a failed pull, dump or migration, or an image that cannot answer, leaves the old release as it was', () => {
    for (const [why, done] of [['fail-pull', [`pull ${NEW}`]], ['fail-ask', [`pull ${NEW}`]], ['old-image', [`pull ${NEW}`]], ['fail-backup', [`pull ${NEW}`, 'backup']], ['fail-migrate', [`pull ${NEW}`, 'backup', `migrate ${NEW}`]]] as const) {
      const b = box([]); b.flag(why); assert.equal(b.run(NEW).code, 1, why); assert.deepEqual(b.log(), done, why); assert.equal(b.tag(), OLD, why);
    }
  });
});

describe('release.sh: a migration the old release cannot live with', () => {
  it('stops web and worker, then dumps, then migrates, then starts the new ones; there is no image to roll back to, and it says so', () => {
    const b = box(TWO); const r = b.run(NEW); assert.equal(r.code, 0, r.out);
    assert.deepEqual(b.log(), [`pull ${NEW}`, 'stop', 'backup', `migrate ${NEW}`, `up ${NEW} web`, `up ${NEW} worker`]);
    assert.equal(b.state('no_way_back'), null); assert.equal(b.state('previous_tag'), null);
    const back = b.run('--rollback'); assert.equal(back.code, 1); saysHow(b, back.out); assert.deepEqual(b.log(), []);
    // The next ordinary release has something to go back to again.
    assert.equal(b.run('v1.2.0').code, 0); assert.equal(b.state('previous_tag'), NEW); assert.equal(b.state('restore_point'), null);
  });
  it('after the migration nothing brings the old image back: not a sick web, not a sick public address, not a second run, not --rollback', () => {
    for (const why of [`fail-health-${NEW}`, 'fail-public']) {
      const b = box(TWO); b.flag(why); const r = b.run(NEW); assert.equal(r.code, 1); assert.ok(!oldStarted(b)); assert.match(r.out, /NOT restored/); saysHow(b, r.out); assert.equal(b.tag(), NEW);
      const again = b.run(NEW); assert.equal(again.code, 1); assert.ok(!oldStarted(b), 'nothing is pending any more, and still'); saysHow(b, again.out);
      const back = b.run('--rollback'); assert.equal(back.code, 1); assert.deepEqual(b.log(), []); saysHow(b, back.out);
      b.flag(why, false); assert.equal(b.run('v1.1.1').code, 0); assert.equal(b.state('no_way_back'), null); assert.match(b.state('restore_point')!, new RegExp(`FROM=${OLD}\\nDUMP=${DUMP}`)); assert.equal(b.state('current_tag'), 'v1.1.1');
    }
  });
  it('a migration that failed: the old release returns only when nothing of it is in, and stays down when some is, or nobody can say', () => {
    const none = box(TWO); none.flag('fail-migrate'); const a = none.run(NEW); assert.equal(a.code, 1); assert.equal(none.log().at(-1), `up ${OLD} web worker`); assert.equal(none.tag(), OLD); assert.equal(none.state('no_way_back'), null);
    const some = box(TWO); some.flag('fail-migrate-after'); const s = some.run(NEW); assert.equal(s.code, 1); assert.ok(!oldStarted(some)); saysHow(some, s.out);
    const mute = box(TWO); mute.flag('fail-migrate'); mute.flag('fail-ask-again'); const m = mute.run(NEW); assert.equal(m.code, 1); assert.ok(!oldStarted(mute)); saysHow(mute, m.out);
    // The connection to the server returns and everything is still pending: a new start, with a new dump and the old release to return to.
    mute.flag('fail-ask-again', false); mute.run(NEW); assert.ok(oldStarted(mute)); assert.equal(mute.state('no_way_back'), null);
  });
  it('without a dump, or without a real stop, nothing is migrated and the old release serves again', () => {
    const skip = box(TWO); const r = skip.run(NEW, '--skip-backup'); assert.equal(r.code, 1); assert.match(r.out, /refused/); assert.deepEqual(skip.log(), [`pull ${NEW}`]); assert.equal(skip.tag(), OLD);
    for (const why of ['fail-backup', 'quiet-backup', 'fail-stop', 'wont-stop']) {
      const b = box(TWO); b.flag(why); assert.equal(b.run(NEW).code, 1, why); assert.ok(!b.log().some((x) => x.startsWith('migrate')), why); assert.equal(b.log().at(-1), `up ${OLD} web worker`, why); assert.equal(b.tag(), OLD, why); assert.equal(b.state('no_way_back'), null, why);
    }
  });
});
