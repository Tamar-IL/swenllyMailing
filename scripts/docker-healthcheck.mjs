#!/usr/bin/env node
// scripts/docker-healthcheck.mjs — the Dockerfile's HEALTHCHECK, made ROLE-AWARE.
//
// Should-fix 2 (`docs/review/26-code-review-2.md`, code review pass 2): the Dockerfile used to
// run one hardcoded HTTP `fetch('.../healthz')` check for every ROLE. `apps/api/src/app.ts`'s
// `listen()` only calls `http.listen()` for `ROLE=web|both` — a `ROLE=worker` container never
// binds a port at all, so that check failed unconditionally, forever, for every worker container:
// not a boot race, a permanent false-negative any restart-on-unhealthy policy or readiness gate
// would act on. See `docs/design/16-deploy.md`'s "container healthchecks" section for the full
// reasoning this script implements.
//
//   ROLE=web|both  → an HTTP GET against /healthz. That endpoint itself checks the database
//                    (`http/server.ts`'s `db.ping()`), so this is a real liveness+readiness check,
//                    not just "the process exists".
//   ROLE=worker    → no HTTP listener exists to ask. Instead: is the WORKER LIVENESS FILE
//                    (`jobs/worker.ts` touches it on every completed `tick()`) fresh? A missing or
//                    stale file means the worker loop has stopped turning — a crash, a hang, or a
//                    process that never started ticking at all.
//
// THE LIVENESS FILE'S CLOCK IS DELIBERATELY REAL WALL-CLOCK TIME, NOT THE INJECTED CLOCK
// CLAUDE.md's "One clock" rule governs everywhere else in this codebase (`db/migrations`'
// retention sweeps, `jobs/queue.ts`'s `run_after`/`locked_at`/`completed_at`). That rule protects
// comparisons BETWEEN a row's own timestamp and the cutoff that reads it, both inside this
// process. This comparison is different in kind: the READER is Docker's own health-check
// subprocess, spawned fresh on each `--interval`, entirely outside this Node process and with no
// way to be handed an injected test clock — the same reason `domain/delivery/canary.ts` measures
// its own provider round-trip with `Date.now()` rather than `clock.now()`. An external, real-OS
// consumer needs real time; there is no "manual clock" for Docker to advance.
import { existsSync, statSync } from 'node:fs';

const ROLE = process.env.ROLE ?? 'both';
const PORT = process.env.PORT || '3000';
const LIVENESS_FILE = process.env.WORKER_LIVENESS_FILE_PATH || '/tmp/swenlly-worker-alive';
// Generous relative to the worker's own idle loop (`WORKER_IDLE_MS` defaults to a few hundred
// ms, and a tick that claims zero jobs still touches the file) — this only needs to catch a HUNG
// or DEAD worker, never police ordinary tick latency under load.
const STALE_AFTER_MS = 60_000;

async function checkHttp() {
  try {
    const res = await fetch(`http://127.0.0.1:${PORT}/healthz`);
    process.exit(res.ok ? 0 : 1);
  } catch {
    process.exit(1);
  }
}

function checkWorkerLiveness() {
  try {
    if (!existsSync(LIVENESS_FILE)) { process.exit(1); return; }
    const ageMs = Date.now() - statSync(LIVENESS_FILE).mtimeMs;
    process.exit(ageMs >= 0 && ageMs < STALE_AFTER_MS ? 0 : 1);
  } catch {
    process.exit(1);
  }
}

if (ROLE === 'worker') checkWorkerLiveness();
else void checkHttp();
