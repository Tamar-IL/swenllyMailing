/**
 * scripts/billing.ts — the operator's billing console (`docs/06-prd-subscription-billing.md`).
 *
 * The support-assisted half of billing, as one CLI with the same database-target safety as
 * `create-tenant.ts` / `tenant-settings.ts` (N-6, RT4-09: `--database`/`--local` are local-dev
 * conveniences, never combined with a live provider; the resolved target is printed first).
 * Every write records `--operator` in the audit row (AC-A1).
 *
 *   npx tsx scripts/billing.ts status          --slug shop
 *   npx tsx scripts/billing.ts approve-trial   --slug shop --operator "dana #1234"        (§5.4)
 *   npx tsx scripts/billing.ts attach-payment  --slug shop --operator "dana #1234" \
 *        --method-ref <provider token> [--label "Visa ····1234"] [--customer-ref <ref>]  (§6.4 phone)
 *   npx tsx scripts/billing.ts start-plan      --slug shop --operator "dana #1234" --plan basic (AC-L6)
 *   npx tsx scripts/billing.ts cancel          --slug shop --operator "dana #1234"        (AC-X5)
 *
 * `attach-payment` takes the TOKEN the provider's virtual terminal returned — never a card number
 * (§8). Anything that looks like one — in the token, the label, the customer ref or the operator
 * name — is refused by the domain guard (`domain/billing/cardData.ts`). `--operator` is recorded
 * together with the OS user and host the command ran from.
 */
import { hostname, userInfo } from 'node:os';
import { createDb } from '../apps/api/src/db/pool.ts';
import { isAnyProviderLive } from '../apps/api/src/config.ts';
import { buildPorts } from '../apps/api/src/composition.ts';
import { systemClock } from '../apps/api/src/lib/clock.ts';
import { loadAccount, sendsUsedInPeriod, activeSubscriberCount } from '../apps/api/src/domain/billing/account.ts';
import {
  approveTrialSends, attachPaymentMethod, cancelAccount, startPlan,
} from '../apps/api/src/domain/billing/renewal.ts';
import { formatShekels } from '../apps/api/src/domain/billing/money.ts';
import { CardDataRefusedError } from '../apps/api/src/domain/billing/cardData.ts';
import { resolveDbTarget, DatabaseTargetRefusedError } from './lib/dbTarget.ts';

const COMMANDS = ['status', 'approve-trial', 'attach-payment', 'start-plan', 'cancel'] as const;
type Command = (typeof COMMANDS)[number];

const arg = (name: string): string | undefined => {
  const index = process.argv.indexOf(`--${name}`);
  return index >= 0 && process.argv[index + 1] ? process.argv[index + 1] : undefined;
};

function usageAndExit(message?: string): never {
  if (message) process.stderr.write(`refused: ${message}\n`);
  process.stderr.write(
    `usage: billing.ts <${COMMANDS.join('|')}> --slug <slug> [--operator <name/ticket>] `
    + '[--plan <code>] [--method-ref <token>] [--label <text>] [--customer-ref <ref>] '
    + '[--database <name> | --local]\n');
  process.exit(64); // EX_USAGE
}

/** A name or ticket, not free prose: what an audit reader needs to find the human (AppSec M2). */
const OPERATOR_SHAPE = /^[\p{L}\p{N}][\p{L}\p{N} .#@_'-]{1,63}$/u;

async function main(): Promise<void> {
  const command = process.argv[2] as Command | undefined;
  if (!command || !COMMANDS.includes(command)) usageAndExit();
  const slug = arg('slug');
  const operator = arg('operator');
  if (!slug) usageAndExit('--slug is required');
  if (command !== 'status' && !operator) usageAndExit('--operator is required for every change (it goes in the audit row)');
  if (operator !== undefined && !OPERATOR_SHAPE.test(operator)) {
    usageAndExit('--operator must be a name or ticket id (letters, digits, space . # @ _ \' -; 2–64 characters)');
  }

  const explicitDatabase = arg('database');
  let resolved;
  try {
    resolved = resolveDbTarget({ explicitDatabase, local: process.argv.includes('--local') });
  } catch (err) {
    if (err instanceof DatabaseTargetRefusedError) {
      process.stderr.write(`refused: ${err.message}\n`);
      process.exit(78); // EX_CONFIG
    }
    throw err;
  }
  const { config, description } = resolved;
  process.stdout.write(`resolved database target: ${description}\n`);
  if (explicitDatabase !== undefined && isAnyProviderLive(config.providers)) {
    process.stderr.write('refused: --database alongside a LIVE provider (N-6, same as create-tenant.ts)\n');
    process.exit(65);
  }
  if (command !== 'status' && !config.billing.enabled) {
    process.stderr.write('refused: BILLING_ENABLED=false in this environment — billing changes are off\n');
    process.exit(78);
  }

  const db = createDb({ appUrl: config.db.appUrl, systemUrl: config.db.systemUrl });
  const clock = systemClock;
  try {
    const tenantId = await db.withSystem(async (tx) => (await tx.query<{ id: string }>(
      `SELECT id FROM tenants WHERE slug = $1::citext`, [slug])).rows[0]?.id);
    if (!tenantId) {
      process.stderr.write(`refused: no tenant with slug ${JSON.stringify(slug)}\n`);
      process.exitCode = 65;
      return;
    }
    // The typed name is a claim; the OS account and host it ran from are facts (AppSec M2). Both
    // go in the audit row, so "who did this" is answerable even when the claim is wrong.
    let osUser = 'unknown';
    try { osUser = userInfo().username; } catch { /* no passwd entry in some containers */ }
    const actor = { type: 'operator' as const, name: `${operator ?? ''} [os:${osUser}@${hostname()}]` };

    switch (command) {
      case 'status': {
        await db.withTenant(tenantId, async (tx) => {
          const a = await loadAccount(tx, tenantId);
          if (!a) throw new Error('no billing account (AC-P1 broken)');
          const used = await sendsUsedInPeriod(tx, tenantId, a.currentPeriodStart);
          const active = await activeSubscriberCount(tx, tenantId);
          process.stdout.write([
            `tenant ${slug}: ${a.state} on ${a.plan.code} v${a.plan.version} (₪${formatShekels(a.plan.priceAgorot)}/month incl. VAT)`,
            `  period: ${a.currentPeriodStart.toISOString()} → ${a.currentPeriodEnd.toISOString()}${a.cancelAtPeriodEnd ? ' (cancels at period end)' : ''}`,
            `  sends: ${used} / ${a.plan.periodBroadcastSends}    active subscribers: ${active} / ${a.plan.maxActiveSubscribers}`,
            `  payment method: ${a.paymentMethodLabel ?? (a.hasPaymentMethod ? '(on file)' : 'none')}`,
            `  failed attempts: ${a.failedAttempts}    next step at: ${a.nextActionAt?.toISOString() ?? '—'}`,
            ...(a.state === 'trialing' ? [`  trial sends approved: ${a.sendsApprovedAt ? a.sendsApprovedAt.toISOString() : 'NO (§5.4 review pending)'}`] : []),
          ].join('\n') + '\n');
        });
        return;
      }
      case 'approve-trial':
        await approveTrialSends(db, tenantId, actor.name, clock.now());
        process.stdout.write(`tenant ${slug}: trial sends approved by ${actor.name}\n`);
        return;
      case 'attach-payment': {
        const methodRef = arg('method-ref');
        if (!methodRef) usageAndExit('--method-ref <provider token> is required');
        // The card-data guard itself lives in the domain (`attachPaymentMethod` → cardData.ts), so
        // every path — this CLI, a future dashboard form — passes through the same check.
        await attachPaymentMethod(db, tenantId, {
          provider: config.billing.paymentProvider, paymentMethodRef: methodRef,
          label: arg('label') ?? null, customerRef: arg('customer-ref') ?? null,
        }, actor);
        process.stdout.write(`tenant ${slug}: payment method attached by ${actor.name}\n`);
        return;
      }
      case 'start-plan': {
        const plan = arg('plan');
        if (!plan) usageAndExit('--plan <code> is required (basic | business | pro)');
        const ports = buildPorts({ config, clock });
        const outcome = await startPlan(
          { db, payment: ports.payment, vatRateBp: config.billing.vatRateBp }, tenantId, plan, clock.now(), actor);
        if (!outcome.ok && outcome.reason === 'stale') {
          process.stderr.write('STOP: the account changed while the provider was answering — money may have moved. '
            + 'Run `status` and check the billing.charge_unapplied audit row BEFORE retrying.\n');
          process.exitCode = 75; // EX_TEMPFAIL
          return;
        }
        if (!outcome.ok) {
          process.stderr.write(`refused: ${outcome.reason}\n`);
          process.exitCode = 65;
          return;
        }
        process.stdout.write(outcome.result.status === 'succeeded'
          ? `tenant ${slug}: charged and ACTIVE on ${plan}\n`
          : `tenant ${slug}: the charge was DECLINED (${outcome.result.code}) — nothing changed\n`);
        if (outcome.result.status !== 'succeeded') process.exitCode = 1;
        return;
      }
      case 'cancel': {
        const outcome = await cancelAccount(db, tenantId, clock.now(), actor);
        process.stdout.write(outcome.ok
          ? `tenant ${slug}: cancellation recorded, effective ${outcome.effectiveAt.toISOString()}\n`
          : `tenant ${slug}: already canceled — no change\n`);
        return;
      }
    }
  } finally {
    await db.close();
  }
}

main().catch((err) => {
  if (err instanceof CardDataRefusedError) {
    process.stderr.write(`refused: ${err.message}\n`);
    process.exit(65);
  }
  process.stderr.write(`${err instanceof Error ? err.stack ?? err.message : String(err)}\n`);
  process.exit(1);
});
