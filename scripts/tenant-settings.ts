/**
 * scripts/tenant-settings.ts — S-5 (critic final pass, `docs/review/29-critic-final.md`): the
 * operator procedure for the two tenant settings the dashboard deliberately will not let the
 * tenant's own owner touch — "support-assisted", not self-serve, and until this file existed
 * that meant "not built and not written down."
 *
 *   1. **`consent_mode` (decision D8).** §2.9B designs a self-serve radio group; D8 overrules it
 *      for the MVP: single opt-in is legally load-bearing at ₪1,000/message (PRD's own
 *      liability figure), so flipping it is a support conversation, not a dashboard click.
 *      `domain/dashboard/settings.ts` returns `consentModeEditable: false` for exactly this
 *      reason, and migration 0002's `tenants_guard_consent_mode` trigger makes it a DATABASE
 *      guarantee, not just a UI omission: `swenlly_app` (every dashboard/API request) gets
 *      `42501 insufficient_privilege` on a `consent_mode` UPDATE. `swenlly_system` — this
 *      script's role, via `db.withSystem` — is the one role the trigger lets through.
 *
 *   2. **`unknown_requester_policy` (A3).** A real column, `'allow'` a real value, and until this
 *      file existed the critic found the ONLY way to set it was `A3.unknown-requester.test.ts`'s
 *      raw `UPDATE` — "settable only by hand-editing a production column."
 *
 * WHO RUNS THIS: an operator, from a shell with the real `DATABASE_URL`/`DATABASE_SYSTEM_URL`
 * (or `--database`/`PGHOST`/`PGPORT` for local dev, mirroring `create-tenant.ts`). There is no
 * platform-operator ROLE in this product (S-3's own recovery-path finding named the same gap for
 * quarantine release) — accountability here is a typed operator STRING in the audit row's
 * `detail.operator`, required on every call, never optional.
 *
 *   npx tsx scripts/tenant-settings.ts --slug shop --operator "dina (support ticket #4821)" \
 *     --consent-mode single
 *
 *   npx tsx scripts/tenant-settings.ts --slug shop --operator "dina (support ticket #4821)" \
 *     --unknown-requester-policy allow
 *
 * 3. **`--clear-drive-degradation <tenant-slug> --reason "<text>"` (R18-2).** Returns a tenant's
 *    `degraded` Drive connection to `active` WITHOUT the quota probe, for the case the probe cannot
 *    run: `about.get` refused for scope under `drive.file` (`integration.quota_probe_unavailable`,
 *    `docs/30-runbook.md` §2a). It refuses without `--reason` and `--operator`, audits
 *    `integration.degradation_cleared_by_operator` with both, and is the ONLY writer other than the
 *    probe and a byte write that may remove a sticky `storage_quota_exceeded` (migration 0251).
 *    Check the customer's Drive actually has room BEFORE running it: a wrong clear costs one failed
 *    upload, after which the account re-degrades.
 *
 *      npx tsx scripts/tenant-settings.ts --operator "dina (ticket #4821)" \
 *        --clear-drive-degradation shop --reason "owner freed 3 GB; about.get is refused for scope"
 *
 *  * 4. **`--resume-outbound <tenant-slug> --reason "<text>"` (R20-6).** Clears the per-tenant
 *    outbound breaker (`tenants.outbound_paused_at`) that paused a tenant's broadcasts after its
 *    rolling 24 h hard-bounce rate crossed 3% or its complaint rate 0.08%. Stamps
 *    `outbound_resumed_at`, which is where the breaker's measurement window restarts (the same 24
 *    hours of history will not re-trip it), and audits `outbound.tenant_resumed` with the operator
 *    and reason. Review the tenant's list BEFORE running it (`docs/30-runbook.md` §2b).
 *
 * 5. **`--clear-provider-halt <provider> --reason "<text>"` (R20-5).** Clears the platform-wide
 *    halt a provider's account suspension set (`outbound_provider_halts`); held broadcasts pick up
 *    on their next re-check (within 15 minutes). Audits `outbound.provider_halt_cleared`. Clear it
 *    only after the provider (AWS) has lifted the pause.
 *
 * 6. **`--set-daily-limit <tenant-slug> --limit <number|plan> --reason "<text>"`.** How many mailing messages this business may
 *    send in a day, above or below its plan's (`plan_daily_limits`); `plan` returns it to the plan's. The provider's own quota
 *    still bounds it. Audited as `tenant.daily_limit_set` with the before and after.
 *
 * At least one of `--consent-mode`/`--unknown-requester-policy` must be given; both may be given
 * in one call. Prints the before → after value(s) and exits non-zero on any refusal (unknown
 * slug, invalid value, or — matching `create-tenant.ts`'s N-6 fix — `--database` alongside a
 * live provider).
 */
import { isAnyProviderLive } from '../apps/api/src/config.ts';
import { createDb } from '../apps/api/src/db/pool.ts';
import { audit } from '../apps/api/src/domain/audit/log.ts';
import { markAccountClearedByOperator } from '../apps/api/src/db/repositories/storageAccounts.ts';
import { clearProviderHalt, resumeTenantOutbound } from '../apps/api/src/domain/broadcast/outboundGate.ts';
import { flagValue, FlagValueError } from './lib/flags.ts';
import { resolveDbTarget, DatabaseTargetRefusedError } from './lib/dbTarget.ts';

// R19-5: a value that starts with `--` is the next flag, never a value (exit 64 below).
const arg = (name: string, fallback?: string): string | undefined => {
  try { return flagValue(process.argv, name, fallback); } catch (err) {
    if (err instanceof FlagValueError) usageAndExit(err.message);
    throw err;
  }
};

const CONSENT_MODE_MAP: Record<string, 'double_opt_in' | 'single_opt_in'> = {
  double: 'double_opt_in', double_opt_in: 'double_opt_in',
  single: 'single_opt_in', single_opt_in: 'single_opt_in',
};
const REQUESTER_POLICY_VALUES = new Set(['confirm', 'allow']);

function usageAndExit(message?: string): never {
  if (message) process.stderr.write(`refused: ${message}\n`);
  process.stderr.write(
    'usage: tenant-settings.ts --slug <slug> --operator <name/ticket, for the audit row> '
    + '[--consent-mode double|single] [--unknown-requester-policy confirm|allow] '
    + '[--database <name>]\n'
    + '  at least one of --consent-mode / --unknown-requester-policy is required.\n');
  process.exit(64); // EX_USAGE
}

async function main(): Promise<void> {
  const slug = arg('slug');
  const operator = arg('operator');
  const consentModeArg = arg('consent-mode');
  const requesterPolicyArg = arg('unknown-requester-policy');

  const clearSlug = arg('clear-drive-degradation');
  const resumeSlug = arg('resume-outbound');
  const haltProvider = arg('clear-provider-halt');
  const limitSlug = arg('set-daily-limit');
  const limitArg = arg('limit');
  const clearReason = arg('reason');
  const operations = [['--clear-drive-degradation', clearSlug], ['--resume-outbound', resumeSlug],
    ['--clear-provider-halt', haltProvider], ['--set-daily-limit', limitSlug]].filter(([, v]) => v !== undefined) as [string, string][];
  if (operations.length > 1) usageAndExit(`${operations.map(([f]) => f).join(' and ')} cannot be combined`);
  const operation = operations[0];
  if (operation) {
    // The audited operator procedures: each requires who and why, and nothing else may ride along.
    if (!operator) usageAndExit(`${operation[0]} requires --operator`);
    if (!clearReason || clearReason.trim() === '') usageAndExit(`${operation[0]} requires --reason "<text>"`);
    if (consentModeArg || requesterPolicyArg) usageAndExit(`${operation[0]} cannot be combined with other changes`);
  } else {
    if (!slug || !operator) usageAndExit();
  }
  if (!operation && !consentModeArg && !requesterPolicyArg) {
    usageAndExit('nothing to change — pass --consent-mode and/or --unknown-requester-policy');
  }

  let dailyLimit: number | null = null;
  if (limitSlug !== undefined && limitArg !== 'plan') {
    dailyLimit = Number(limitArg);
    if (!limitArg || !/^[0-9]{1,7}$/.test(limitArg) || dailyLimit < 1) usageAndExit('--limit must be a whole number from 1, or "plan"');
  }

  let consentMode: 'double_opt_in' | 'single_opt_in' | undefined;
  if (consentModeArg !== undefined) {
    consentMode = CONSENT_MODE_MAP[consentModeArg];
    if (!consentMode) usageAndExit(`--consent-mode must be "double" or "single", not ${JSON.stringify(consentModeArg)}`);
  }
  if (requesterPolicyArg !== undefined && !REQUESTER_POLICY_VALUES.has(requesterPolicyArg)) {
    usageAndExit(`--unknown-requester-policy must be "confirm" or "allow", not ${JSON.stringify(requesterPolicyArg)}`);
  }
  const requesterPolicy = requesterPolicyArg as 'confirm' | 'allow' | undefined;

  // Same local-dev-convenience shape as `create-tenant.ts` (PGHOST/PGPORT/--database/--local),
  // and the SAME N-6 fix: --database is a local-dev convenience only and must never combine with
  // a live provider — see that script's header for the exact hazard this refuses.
  //
  // RT4-09 (fix round 7B, `docs/review/31-red-team-pass4.md`): DATABASE_URL being merely UNSET is
  // no longer read as permission to fall back to the local convenience — reproduced live during
  // that pass against the SHARED DEV DATABASE (`unknown_requester_policy` flipped from `confirm`
  // to `allow` by a shell that had simply forgotten to export DATABASE_URL). `--local` is the
  // explicit opt-in that convenience now requires — see `scripts/lib/dbTarget.ts`.
  const explicitDatabase = arg('database');
  const local = process.argv.includes('--local');
  let resolved;
  try {
    resolved = resolveDbTarget({ explicitDatabase, local });
  } catch (err) {
    if (err instanceof DatabaseTargetRefusedError) {
      process.stderr.write(`refused: ${err.message}\n`);
      process.exit(78); // EX_CONFIG
      return;
    }
    throw err;
  }
  const { config, description: resolvedDatabaseTarget } = resolved;
  // Printed BEFORE anything runs (RT4-09: "print the resolved target before acting").
  process.stdout.write(`resolved database target: ${resolvedDatabaseTarget}\n`);

  if (explicitDatabase !== undefined && isAnyProviderLive(config.providers)) {
    process.stderr.write(
      `refused: --database ${JSON.stringify(explicitDatabase)} was given alongside a LIVE `
      + 'provider — --database is a local-dev convenience only (N-6, same as create-tenant.ts). '
      + 'For a real deployment, unset --database and point DATABASE_URL/DATABASE_SYSTEM_URL at '
      + 'the real database directly.\n');
    process.exit(65); // EX_DATAERR
    return;
  }

  const db = createDb({ appUrl: config.db.appUrl, systemUrl: config.db.systemUrl });

  if (limitSlug !== undefined) {
    try {
      const before = await db.withSystem(async (tx) => {
        const tenant = (await tx.query<{ id: string; b: number | null }>(
          `SELECT id, daily_send_budget AS b FROM tenants WHERE slug = $1::citext FOR UPDATE`, [limitSlug])).rows[0];
        if (!tenant) return null;
        await tx.query(`UPDATE tenants SET daily_send_budget = $2 WHERE id = $1`, [tenant.id, dailyLimit]);
        await audit(tx, {
          tenantId: tenant.id, action: 'tenant.daily_limit_set', decision: 'accepted', actorType: 'system',
          detail: { operator, reason: clearReason, before: tenant.b, after: dailyLimit, resolvedDatabaseTarget },
        });
        return { b: tenant.b };
      });
      if (!before) {
        process.stderr.write(`refused: no tenant with slug ${JSON.stringify(limitSlug)}\n`);
        process.exitCode = 65;
        return;
      }
      process.stdout.write(`tenant ${limitSlug}: daily limit ${before.b ?? 'plan'} -> ${dailyLimit ?? 'plan'} by ${operator}\n`);
    } finally {
      await db.close();
    }
    return;
  }

  if (resumeSlug !== undefined || haltProvider !== undefined) {
    try {
      const at = new Date();
      if (resumeSlug !== undefined) {
        const outcome = await db.withSystem(async (tx) => {
          const tenant = (await tx.query<{ id: string }>(
            `SELECT id FROM tenants WHERE slug = $1::citext`, [resumeSlug])).rows[0];
          if (!tenant) return 'no_tenant' as const;
          if (!(await resumeTenantOutbound(tx, tenant.id, at))) return 'not_paused' as const;
          await audit(tx, {
            tenantId: tenant.id, action: 'outbound.tenant_resumed', decision: 'accepted', actorType: 'system',
            detail: { operator, reason: clearReason, resolvedDatabaseTarget },
          });
          return 'resumed' as const;
        });
        if (outcome !== 'resumed') {
          process.stderr.write(outcome === 'no_tenant'
            ? `refused: no tenant with slug ${JSON.stringify(resumeSlug)}\n`
            : `refused: tenant ${resumeSlug} outbound is not paused\n`);
          process.exitCode = 65;
          return;
        }
        process.stdout.write(`tenant ${resumeSlug}: outbound resumed by ${operator}; the breaker measures from now\n`);
      } else {
        const cleared = await db.withSystem(async (tx) => {
          if (!(await clearProviderHalt(tx, haltProvider!))) return false;
          await audit(tx, {
            tenantId: null, action: 'outbound.provider_halt_cleared', decision: 'accepted', actorType: 'system',
            detail: { provider: haltProvider, operator, reason: clearReason, resolvedDatabaseTarget },
          });
          return true;
        });
        if (!cleared) {
          process.stderr.write(`refused: provider ${JSON.stringify(haltProvider)} has no halt to clear\n`);
          process.exitCode = 65;
          return;
        }
        process.stdout.write(`provider ${haltProvider}: halt cleared by ${operator}; held broadcasts resume on their next re-check\n`);
      }
    } finally {
      await db.close();
    }
    return;
  }

  if (clearSlug !== undefined) {
    try {
      const tenant = await db.withSystem(async (tx) => (await tx.query<{ id: string }>(
        `SELECT id FROM tenants WHERE slug = $1::citext`, [clearSlug])).rows[0]);
      if (!tenant) {
        process.stderr.write(`refused: no tenant with slug ${JSON.stringify(clearSlug)}\n`);
        process.exitCode = 65; // EX_DATAERR
        return;
      }
      // `storage_accounts` rows are tenant-scoped under RLS, so this runs as the tenant-bound role
      // (`withTenant`), never `withSystem`, which sees only platform rows.
      const cleared = await db.withTenant(tenant.id, async (tx) => {
        const row = await markAccountClearedByOperator(tx, tenant.id, new Date());
        if (!row) return null;
        await audit(tx, {
          tenantId: tenant.id, action: 'integration.degradation_cleared_by_operator', decision: 'accepted',
          actorType: 'system', actorEmail: null, subjectType: 'storage_account', subjectId: row.id,
          detail: { storageAccountId: row.id, previousCode: row.previousCode, operator, reason: clearReason, resolvedDatabaseTarget },
        });
        return row;
      });
      if (!cleared) {
        process.stderr.write(`refused: tenant ${clearSlug} has no degraded Drive connection to clear\n`);
        process.exitCode = 65;
        return;
      }
      process.stdout.write(`tenant ${clearSlug}: Drive connection ${cleared.id} cleared by ${operator} (was ${cleared.previousCode ?? 'no code'})\n`);
    } finally {
      await db.close();
    }
    return;
  }

  try {
    await db.withSystem(async (tx) => {
      const before = await tx.query<{
        id: string; consent_mode: string; unknown_requester_policy: string;
      }>(
        `SELECT id, consent_mode::text AS consent_mode,
                unknown_requester_policy::text AS unknown_requester_policy
           FROM tenants WHERE slug = $1::citext`,
        [slug]);
      const row = before.rows[0];
      if (!row) {
        process.stderr.write(`refused: no tenant with slug ${JSON.stringify(slug)}\n`);
        process.exitCode = 65; // EX_DATAERR
        return;
      }

      const changes: Record<string, { before: string; after: string }> = {};
      if (consentMode && consentMode !== row.consent_mode) {
        changes['consentMode'] = { before: row.consent_mode, after: consentMode };
      }
      if (requesterPolicy && requesterPolicy !== row.unknown_requester_policy) {
        changes['unknownRequesterPolicy'] = { before: row.unknown_requester_policy, after: requesterPolicy };
      }

      if (Object.keys(changes).length === 0) {
        process.stdout.write(`tenant ${slug}: already at the requested value(s) — no change made\n`);
        return;
      }

      // swenlly_system is the one role migration 0002's tenants_guard_consent_mode trigger lets
      // update consent_mode; unknown_requester_policy carries no such trigger, updated here for
      // the same reason: one operator procedure for both support-assisted settings, not two.
      await tx.query(
        `UPDATE tenants SET
           consent_mode = COALESCE($2::consent_mode, consent_mode),
           unknown_requester_policy = COALESCE($3::unknown_requester_policy, unknown_requester_policy)
         WHERE id = $1`,
        [row.id, consentMode ?? null, requesterPolicy ?? null]);

      // S-5: audited with actor = the operator string, not a dashboard user (there is no
      // platform-operator role in this product) — `tenant.settings_changed_by_operator` is a
      // distinct action from `dashboard.settings_changed` for exactly that reason.
      await audit(tx, {
        tenantId: row.id, action: 'tenant.settings_changed_by_operator', decision: 'accepted',
        actorType: 'system', actorEmail: null,
        // RT4-09: `resolvedDatabaseTarget` is a sibling of `changes`, never merged into it — the
        // existing "audited with actor = the operator STRING" test asserts `detail['changes']`
        // by deepEqual, and that assertion is unaffected by an additional sibling key.
        detail: { operator, changes, resolvedDatabaseTarget },
      });

      process.stdout.write(`tenant ${slug}: updated by ${operator}\n`);
      for (const [field, change] of Object.entries(changes)) {
        process.stdout.write(`  ${field}: ${change.before} -> ${change.after}\n`);
      }
      if (changes['consentMode']?.after === 'single_opt_in') {
        process.stdout.write(
          '  NOTE (D8): single opt-in is legally load-bearing at ₪1,000/message — confirm '
          + 'this was an explicit, informed customer request before closing the ticket.\n');
      }
    });
  } finally {
    await db.close();
  }
}

await main();
