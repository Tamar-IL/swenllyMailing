/**
 * apps/api/test/helpers/app.ts — one running application, wired to fakes and a real database.
 *
 * `createTestApp` is the whole test harness of architecture §7.4: `createApp` is called directly
 * with fake ports, so there is no network anywhere, and the HTTP layer is exercised through
 * Fastify's `inject` rather than a listening socket. The database is real, because the
 * invariants under test are enforced by the schema and a fake database would prove nothing.
 */
import { parseConfig, type Config } from '../../src/config.ts';
import { createApp, type App } from '../../src/app.ts';
import { buildPorts } from '../../src/composition.ts';
import { systemClock, type Clock } from '../../src/lib/clock.ts';
import { silentLogger, createLogger } from '../../src/lib/logger.ts';
import { baseScenario, type ProviderScenario } from '../../src/adapters/fakes/scenarios.ts';
import type { FakeOutboundMail } from '../../src/adapters/fakes/fakeOutbound.ts';
import { createFakeSesOutbound, type FakeSesOutbound } from '../../src/adapters/fakes/fakeSesOutbound.ts';
import type { FakeInboundMail } from '../../src/adapters/fakes/fakeInbound.ts';
import type { FakePrivateShare } from '../../src/adapters/fakes/fakePrivateShare.ts';
import { createTestDatabase, url } from './db.ts';
import type { WebhookHttpPort } from '../../src/ports/webhookHttp.ts';
import type { InboundMailPort } from '../../src/ports/types.ts';
import type { Db } from '../../src/db/pool.ts';

export const TEST_SIGNING_KEY = 'test-mailgun-signing-key';
export const TEST_PATH_SECRET = 'test-inbound-path-secret';
export const TEST_MAIL_DOMAIN = 'mg.swenlly.test';
export const TEST_AUTHSERV_ID = 'mx.mailgun.org';

export type TestApp = {
  app: App;
  db: Db;
  database: string;
  config: Config;
  clock: Clock;
  inbound: FakeInboundMail;
  /** The fake BREVO-shaped provider. Active unless `ses` was requested, then it is the registered fallback. */
  outbound: FakeOutboundMail;
  /** R20: present when the app was built with `outbound: 'ses'` — then THIS is the active, sending provider. */
  ses?: FakeSesOutbound;
  privateShare: FakePrivateShare;
  /** Captured log lines, for the tests that assert on redaction. */
  logs: Record<string, unknown>[];
  drop: () => Promise<void>;
};

export type TestAppOptions = {
  label: string;
  scenario?: ProviderScenario;
  clock?: Clock;
  env?: Record<string, string>;
  captureLogs?: boolean;
  /**
   * R20: `'ses'` makes the REAL SES adapter (over a fake SES client) the active sender, with the
   * fake Brevo-shaped provider registered as the fallback — the topology of "PROVIDER_OUTBOUND=ses
   * with a Brevo token still configured". `PROVIDER_OUTBOUND=ses` itself cannot be set under
   * NODE_ENV=test (every live mode is refused), so this swaps the built ports instead; everything
   * downstream of `buildPorts` is the production code path.
   */
  outbound?: 'brevo' | 'ses';
  /**
   * FT-2 Phase 4: switch the assistant ON against the scripted fake model (`PROVIDER_LLM=fake`, the offline default). The
   * `swenlly_assistant` login URL needs the throwaway database's name, which only exists once `createTestDatabase` ran, so it
   * is filled in here and not in `testEnv`. The fake is `app.ports.llm`; `options.env` still wins over both settings.
   */
  assistant?: boolean;
  /**
   * Replace the fake inbound port with a LIVE adapter (over injected DNS), so a test drives the
   * production sender verification through the real webhook. `PROVIDER_INBOUND=mailgun` cannot be
   * set under NODE_ENV=test, the same reason `outbound: 'ses'` swaps a port. `t.inbound` is then
   * not a fake: build the payload with `helpers/signedMail.ts`.
   */
  inboundMail?: InboundMailPort;
  /** Where outgoing webhooks go, instead of the internet. */
  webhookHttp?: WebhookHttpPort;
};

export function testEnv(database: string, extra: Record<string, string> = {}): Record<string, string> {
  return {
    NODE_ENV: 'test',
    ROLE: 'both',
    LOG_LEVEL: 'silent',
    PLATFORM_MAIL_DOMAIN: TEST_MAIL_DOMAIN,
    // https, not the http default: RFC 8058 one-click requires it, so a test run on an http
    // base URL would silently exercise the degraded header path instead of the shipped one.
    APP_BASE_URL: 'https://app.swenlly.test',
    DATABASE_URL: url('swenlly_app', database),
    DATABASE_SYSTEM_URL: url('swenlly_system', database),
    MAILGUN_WEBHOOK_SIGNING_KEY: TEST_SIGNING_KEY,
    MAILGUN_INBOUND_AUTHSERV_ID: TEST_AUTHSERV_ID,
    INBOUND_WEBHOOK_PATH_SECRET: TEST_PATH_SECRET,
    // C-1: the shipped DEFAULT is `false` (every message quarantines) — correct for a fresh
    // deployment, but it would flip every existing suite's meaning from "does the auth gate work"
    // to "does the interlock work" if left at its default here. The whole rest of the suite is
    // written against the fake provider, which only ever fabricates evidence deterministically
    // (never against a live payload), so asserting `true` here is the harness's own stand-in for
    // "the live verification in docs/30-runbook.md has been performed" — explicit, not inherited,
    // per CLAUDE.md §3's "a trust rule applies at every entrance". Tests of the interlock ITSELF
    // (`RT-01.auth-results-field-forgery.test.ts`'s C-1 cases, `authGate.test.ts`) override this
    // back to `false` explicitly.
    INBOUND_AUTHRESULTS_VERIFIED: 'true',
    // D9's digest scheduler is default-ON in production; OFF here so no suite sees a surprise
    // owner_digest mail after the tenant's local 08:00. `digest-scheduler.test.ts` opts in.
    DIGEST_CHECK_INTERVAL_MS: '0',
    // Subscription billing is default-ON in production. OFF here for the same reason
    // INBOUND_AUTHRESULTS_VERIFIED is pinned above: every pre-billing suite was written against a
    // world with no plan, no quota and no trial review, and leaving the default would flip each
    // one's meaning to "does the billing gate refuse this". The billing suites
    // (`acceptance/BILL-*.test.ts`) opt back in explicitly with BILLING_ENABLED=true.
    BILLING_ENABLED: 'false',
    BILLING_CHECK_INTERVAL_MS: '0',
    // Default-ON in production. OFF here: a suite that sends on the real clock must not fail on Shabbat, and one on a
    // manual clock must not stall because its date is a festival. `broadcast-rest-pause.test.ts` opts in.
    BROADCAST_REST_PAUSE: 'false',
    AUTOMATION_CHECK_INTERVAL_MS: '0',
    // On in production; `send-limits.test.ts` opts in.
    RESCUE_CHECK_INTERVAL_MS: '0',
    ...extra,
  };
}

export async function createTestApp(options: TestAppOptions): Promise<TestApp> {
  const ctx = await createTestDatabase(options.label, options.clock);
  try {
    const clock = options.clock ?? systemClock;
    const scenario = options.scenario ?? baseScenario('default');
    const assistantEnv = options.assistant ? { ASSISTANT_ENABLED: 'true', DATABASE_ASSISTANT_URL: url('swenlly_assistant', ctx.database) } : {};
    const config = parseConfig(testEnv(ctx.database, { ...assistantEnv, ...(options.env ?? {}) }));

    const logs: Record<string, unknown>[] = [];
    const logger = options.captureLogs
      ? createLogger({ level: 'debug', sink: (line) => logs.push(line) })
      : silentLogger();

    const built = buildPorts({ config, clock, scenario });
    const fakeBrevo = built.outboundMail as FakeOutboundMail;
    const ses = options.outbound === 'ses'
      ? createFakeSesOutbound({ clock, scenario, platformMailDomain: TEST_MAIL_DOMAIN })
      : null;
    const withInbound = { ...built, ...(options.inboundMail ? { inboundMail: options.inboundMail } : {}), ...(options.webhookHttp ? { webhookHttp: options.webhookHttp } : {}) };
    const ports = ses
      ? { ...withInbound, outboundMail: ses, outboundProviders: { ses, brevo: fakeBrevo } }
      : withInbound;
    const app = createApp({ config, db: ctx.db, ports, clock, logger });

    return {
      app, db: ctx.db, database: ctx.database, config, clock, logs,
      inbound: ports.inboundMail as FakeInboundMail,
      outbound: fakeBrevo, ...(ses ? { ses } : {}),
      privateShare: ports.privateShare as FakePrivateShare,
      drop: async () => {
        await app.worker.stop();
        await app.http.close().catch(() => {});
        await ctx.drop();
      },
    };
  } catch (err) {
    // A throw after the database exists (a bad config, say) would otherwise leak a live pool and
    // hang the whole test run on an open handle rather than failing the one case.
    await ctx.drop().catch(() => {});
    throw err;
  }
}

export type TestTenant = {
  id: string;
  slug: string;
  displayName: string;
  ownerEmail: string;
  address: (suffix?: string) => string;
};

/**
 * Provision a tenant the way the platform does: on the SYSTEM pool. `swenlly_app` cannot create
 * a tenant at all — its own `WITH CHECK` would have to know the new id first — so this is not a
 * test shortcut, it is the real provisioning path (data model §8).
 */
export async function createTenant(
  db: Db, slug: string,
  overrides: Partial<{ consentMode: string; ownerEmail: string; status: string; displayName: string }> = {},
): Promise<TestTenant> {
  const ownerEmail = overrides.ownerEmail ?? `owner@${slug}.example`;
  // C5: `display_name` and `owner_email` are unbounded free text on the settings screen, so a
  // test has to be able to set a realistic long one — that is the whole shape of the C5 bug.
  const displayName = overrides.displayName ?? `${slug} publishing`;
  const id = await db.withSystem(async (tx) => {
    const r = await tx.query<{ id: string }>(
      `INSERT INTO tenants (slug, display_name, owner_email, consent_mode, status)
       VALUES ($1,$2,$3::citext,$4::consent_mode,$5::tenant_status) RETURNING id`,
      [slug, displayName, ownerEmail, overrides.consentMode ?? 'double_opt_in', overrides.status ?? 'active']);
    return r.rows[0]!.id;
  });
  return {
    id, slug, displayName, ownerEmail,
    address: (suffix = '') => `cust-${slug}${suffix}@${TEST_MAIL_DOMAIN}`,
  };
}
