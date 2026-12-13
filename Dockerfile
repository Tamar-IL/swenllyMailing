# syntax=docker/dockerfile:1
#
# One image, two roles (architecture §1, §7.4): ROLE=web | worker | both, read at boot by
# apps/api/src/app.ts — `listen()` decides what to start, never what to build. The same image is
# `docker run -e ROLE=web ...` for the HTTP+dashboard process and `docker run -e ROLE=worker ...`
# for the job worker (inbound pipeline, broadcast sends, the four purge jobs, the stale-job
# reaper — see docs/design/16-deploy.md). There is no separate worker Dockerfile.
#
# WHY THIS SHIPS `tsx`, NOT A COMPILED BUILD: the repo's own tsconfig.json sets `noEmit: true`
# (tsc is a type-checker only, per package.json's `typecheck` script) and every source file
# imports its siblings with an explicit `.ts` extension (`from '../db/pool.ts'`), which plain
# Node ESM cannot resolve to compiled `.js` output without rewriting every import — the same
# `tsx apps/api/src/main.ts` command already used by `npm start`/`dev`/every test lane is the
# one honest choice here, not a shortcut; `tsx` was reclassified from devDependencies to
# dependencies in package.json for exactly this reason (it is a request-path dependency in
# every environment already, not a dev-only tool).
#
# No Docker daemon is available in this build environment to run `docker build` — validated
# instead by hadolint and by executing this file's RUN steps against a scratch copy of the repo:
# `npm ci --omit=dev` (retains tsx, drops typescript/@types — see the lockfile diff), the web
# build, and `tsx apps/api/src/main.ts` from that exact `--omit=dev` install, which starts and
# fails the config schema cleanly on missing DATABASE_URL — proof the runtime command path works.
# See the devops report for the full transcript.

FROM node:22-bookworm-slim AS builder
WORKDIR /app

# Workspace manifests first so this layer caches across source-only changes.
COPY package.json package-lock.json ./
COPY apps/api/package.json apps/api/package.json
COPY apps/web/package.json apps/web/package.json
RUN npm ci

# Now the source. The builder needs the API's source too, even though it never runs it here,
# because `apps/web/tsconfig.json`'s own project reference and this Dockerfile's COPY layering
# are simplest when "the repo" is one COPY rather than a per-workspace one.
COPY tsconfig.base.json tsconfig.json ./
COPY apps/api apps/api
COPY apps/web apps/web
COPY scripts scripts
COPY db db

# Only the static dashboard bundle is a build ARTIFACT; the API ships as source (see above).
RUN npm run web:build


FROM node:22-bookworm-slim AS runtime
WORKDIR /app
ENV NODE_ENV=production \
    ROLE=both \
    PORT=3000

COPY package.json package-lock.json ./
COPY apps/api/package.json apps/api/package.json
COPY apps/web/package.json apps/web/package.json
# --omit=dev drops typescript/@types/*; tsx (a `dependencies` entry — see header) and every
# runtime library (fastify, pg, pino, zod, @node-rs/argon2, @fastify/*) stay. `apps/web`'s own
# `dependencies` (react et al.) are installed too under npm workspaces' hoisted node_modules —
# unused by this process (the dashboard ships pre-built below), a few MB accepted rather than
# fighting the hoisting model for a monorepo this small.
RUN npm ci --omit=dev

# The API ships as TypeScript SOURCE, run by tsx (see header) — there is no compiled output to
# copy instead. The dashboard ships as its BUILT static bundle, which apps/api/src/app.ts
# resolves relative to its own file (`../../web/dist`), independent of the process's cwd.
COPY apps/api/src apps/api/src
COPY scripts scripts
COPY db db
COPY --from=builder /app/apps/web/dist apps/web/dist

# The official image's built-in `node` user/group (uid/gid 1000) — no separate useradd needed.
# /data/blobs is PROVIDER_BLOB=fs's mount point (deploy/docker-compose.yml): creating it here,
# owned by `node`, is what makes a fresh named volume mounted over it writable by the app — Docker
# copies the image directory's ownership into an empty volume on first mount.
RUN mkdir -p /data/blobs && chown -R node:node /app /data/blobs
# hadolint ignore=DL3066
USER node

EXPOSE 3000

# ROLE-AWARE (Should-fix 2, `docs/review/26-code-review-2.md`): ROLE=worker binds no HTTP port at
# all (apps/api/src/app.ts's listen()), so a bare HTTP fetch here would report every worker
# container permanently unhealthy — not a boot race, a false negative for its whole life.
# scripts/docker-healthcheck.mjs branches on $ROLE: an HTTP GET against /healthz for web/both, or
# the worker's own liveness-file freshness for worker — see that script's header for the full
# reasoning and docs/design/16-deploy.md's "container healthchecks" section for the deploy-level
# summary. No curl/wget dependency either way — Node 22 ships a global `fetch`.
HEALTHCHECK --interval=10s --timeout=3s --start-period=10s --retries=3 \
  CMD ["node", "scripts/docker-healthcheck.mjs"]

CMD ["node_modules/.bin/tsx", "apps/api/src/main.ts"]
