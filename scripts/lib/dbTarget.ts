/**
 * scripts/lib/dbTarget.ts — shared "which database is this CLI about to touch" resolution for
 * every operator CLI (`create-tenant.ts`, `tenant-settings.ts`).
 *
 * RT4-09 (AI Red Team pass 4, `docs/review/31-red-team-pass4.md`, fix round 7B): the ORIGINAL
 * shape in both scripts treated "DATABASE_URL is simply unset" as silent permission to retarget a
 * hard-coded local socket (`/tmp/pgsock:55432`) and a hard-coded database name (`swenlly`) — the
 * SAME convenience `--database` opts into deliberately, but reached with no flag at all. Reproduced
 * live during that pass: an operator shell that forgot to export `DATABASE_URL` ran
 * `tenant-settings.ts` and silently flipped the SHARED DEV DATABASE's `unknown_requester_policy`
 * (A3) from `confirm` to `allow`, printing a success message. The existing N-6 fix
 * (`--database` alongside a live provider) only guards the branch where `--database` was actually
 * typed; this closes the other one.
 *
 * THE FIX: local convenience now requires an EXPLICIT opt-in — either `--database <name>` (as
 * before) or the new bare `--local` flag (this module's addition, defaulting to database
 * `swenlly`, PGHOST/PGPORT exactly as `--database` already did). Neither given, and `DATABASE_URL`
 * unset, is a REFUSAL — never a guess. Exit code 78 (EX_CONFIG, sysexits.h): distinct from the
 * 64 (EX_USAGE) and 65 (EX_DATAERR) both scripts already use, so a caller — and
 * `create-tenant-cli.test.ts`'s existing "own case: live provider, no --database" test, which
 * asserts `status !== 65` — can tell this refusal apart from either.
 *
 * `description` is CREDENTIAL-FREE by construction (host/port/database name only, never a
 * password or a raw connection string) — both callers print it before acting AND fold it into the
 * audit row the action writes, so the accountability record names the database it landed in
 * regardless of which one that turned out to be (the RT4-09 finding's own point: "the audit row
 * lands in the wrong database too").
 */
import { loadConfig, parseConfig, type Config } from '../../apps/api/src/config.ts';

export class DatabaseTargetRefusedError extends Error {}

export type ResolvedDbTarget = {
  config: Config;
  /** Was this the `--database`/`--local` convenience path, or a real `DATABASE_URL`? Callers use
   *  this for the EXISTING N-6 check (`explicitDatabase !== undefined && isAnyProviderLive(...)`),
   *  which stays keyed on `--database` specifically, not on this broader flag. */
  usingLocalConvenience: boolean;
  /** credential-free, e.g. "swenlly@/tmp/pgsock:55432 (--local)" or "swenlly_prod@db.internal:5432
   *  (DATABASE_URL)" — printed before acting and recorded in the audit row (RT4-09). */
  description: string;
};

/** Never throws — an unparseable DATABASE_URL is described opaquely rather than risking a
 *  credential (a password segment) leaking into stdout or an audit row. A bare `postgres://
 *  role@/db?host=...&port=...` (the local-convenience shape, empty authority host) is not a
 *  valid WHATWG URL at all — see `resolveDbTarget`'s local branch, which builds its own
 *  description directly from the parts it already has instead of round-tripping through this. */
function describeUrl(raw: string, via: string): string {
  try {
    const u = new URL(raw);
    const database = u.pathname.replace(/^\//, '') || '(default)';
    const host = u.hostname || '(default)';
    const port = u.port || '(default)';
    return `${database}@${host}:${port} (${via})`;
  } catch {
    return `(unparseable DATABASE_URL — not printed, may carry credentials) (${via})`;
  }
}

export function resolveDbTarget(
  opts: { explicitDatabase?: string | undefined; local: boolean },
): ResolvedDbTarget {
  const { explicitDatabase, local } = opts;
  const usingLocalConvenience = explicitDatabase !== undefined || local;

  if (!usingLocalConvenience) {
    if (!process.env['DATABASE_URL']) {
      throw new DatabaseTargetRefusedError(
        'DATABASE_URL is not set, and neither --local nor --database was passed. Refusing to '
        + 'guess a database (RT4-09: this silently retargeted the shared dev database at HEAD). '
        + 'Pass --local to target the dev socket explicitly (PGHOST/PGPORT, default '
        + '/tmp/pgsock:55432, database "swenlly"), or set DATABASE_URL (and DATABASE_SYSTEM_URL) '
        + 'to point at the real deployment.');
    }
    const config = loadConfig();
    return { config, usingLocalConvenience: false, description: describeUrl(process.env['DATABASE_URL'], 'DATABASE_URL') };
  }

  const database = explicitDatabase ?? 'swenlly';
  const host = process.env['PGHOST'] ?? '/tmp/pgsock';
  const port = process.env['PGPORT'] ?? '55432';
  const url = (role: string) => `postgres://${role}@/${database}?host=${encodeURIComponent(host)}&port=${port}`;
  const config = parseConfig({
    ...process.env,
    DATABASE_URL: url('swenlly_app'),
    DATABASE_SYSTEM_URL: url('swenlly_system'),
  });
  const via = explicitDatabase !== undefined ? '--database' : '--local';
  // Built directly from the known parts, not round-tripped through `new URL()` — see
  // `describeUrl`'s comment: this exact shape (empty authority host, `?host=`/`?port=` query
  // params) is not a parseable WHATWG URL at all.
  return { config, usingLocalConvenience: true, description: `${database}@${host}:${port} (${via})` };
}
