/**
 * RT5-07 (AI Red Team, pass 5 — **Medium**) — *when Google returns no `id_token`, the connect
 * handler invents the account's identity (`randomUUID()`), and the "one tenant per Google
 * account" unique index silently stops protecting anything — while every row still LOOKS
 * identified.*
 *
 *     // domain/integrations/driveConnect.ts
 *     const externalAccountId = tokenResp.idToken?.sub ?? randomUUID();
 *
 * `external_account_id` is documented as Google's `sub`, "a stable account identity"
 * (architecture §1.4), and it is the key of
 * `storage_accounts_one_tenant_per_google_account` — the control §1.6 and founder concern 7 rely
 * on to refuse "החשבון הזה כבר מחובר לחשבון סוונלי אחר". Two tenants sharing one Drive is
 * explicitly the thing that must not happen: one share-velocity budget spent by two customers,
 * two customers' files mingled in one account, and a disconnect by either that only half applies.
 *
 * With a locally-minted UUID in that column, the index can never collide: this test connects the
 * SAME Google account to two different tenants and both come back `connected`, `status='active'`,
 * with two different, invented `external_account_id`s. Nothing is audited as "identity unknown";
 * `account_email` is stored as the empty string, so even the human-readable hint is gone.
 *
 * REACHABILITY, honestly stated. The one-line decorator below models a token response with no
 * `id_token` — which happens if the user's granular consent drops `openid`, if a future Google
 * change alters the response, if `decodeIdToken` returns null (malformed JWT / no `sub`), and
 * **by design** if §1.4's own documented fallback is ever taken ("the fallback is to drop both
 * [openid/userinfo.email] and set `external_account_id` to NULL"). That fallback leaves the index
 * visibly unenforced — a reviewer reading `WHERE external_account_id IS NOT NULL` sees it. A
 * random UUID leaves it invisibly unenforced, which is the defect: **never store a locally
 * invented value in a column whose whole purpose is to be the provider's identity.**
 *
 * CORRECTED INVARIANT: no `id_token` ⇒ either the connection is refused, or
 * `external_account_id` is NULL (§1.4's own fallback). Never a value we made up.
 */
import { after, before, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { clusterIsUp } from '../helpers/db.ts';
import { createTenant } from '../helpers/app.ts';
import { signIn } from '../helpers/dashboard.ts';
import { createDriveTestApp, type DriveTestApp } from '../helpers/driveApp.ts';
import { buildDriveIntegrationPorts } from '../../src/composition.ts';
import {
  handleCallback, startConnect, type CallbackOutcome, type DriveConnectDeps,
} from '../../src/domain/integrations/driveConnect.ts';
import type { OAuthClientPort } from '../../src/ports/oauth.ts';
import { sha256Hex } from '../../src/lib/secrets.ts';

describe('RT5-07: an unidentified Google account is never given an invented identity', () => {
  let t: DriveTestApp;

  before(async () => {
    assert.ok(clusterIsUp(), 'the PostgreSQL cluster must be running');
    t = await createDriveTestApp({ label: 'rt5-07' });
  });
  after(async () => { await t?.drop(); });

  it('two tenants cannot both hold a live connection to one Google account', async () => {
    const ports = buildDriveIntegrationPorts(t.config);
    // The ONLY modelled change: Google's token response carries no id_token.
    const oauth: OAuthClientPort = {
      provider: 'google',
      authorizeUrl: (p) => ports.driveOAuth.authorizeUrl(p),
      exchangeCode: async (p) => ({ ...(await ports.driveOAuth.exchangeCode(p)), idToken: null }),
      refresh: (rt) => ports.driveOAuth.refresh(rt),
      revoke: (tok) => ports.driveOAuth.revoke(tok),
    };
    const deps: DriveConnectDeps = {
      db: t.db, clock: t.clock, queue: t.app.queue, oauth, kms: ports.kms,
      pkceSecret: t.config.driveConnect.pkceSecret,
      alertWindowSeconds: t.config.alerts.windowSeconds,
      stateTtlSeconds: t.config.driveConnect.stateTtlSeconds,
      quota: t.app.ports.driveQuota, quotaHeadroomBytes: t.config.driveConnect.quotaHeadroomBytes,
    };

    /** The real `/connect` → Google → `/callback` state machine, one session, one tenant. */
    const connectSameGoogleAccount = async (tenantId: string, userId: string): Promise<CallbackOutcome> => {
      const sessionKey = sha256Hex(`rt5-07-session-${tenantId}`);
      const { authorizeUrl } = await startConnect(deps, { tenantId, userId, sessionKey });
      t.server.nextAccount('one-and-the-same-google-account', { email: 'shared@gmail.example' });
      const res = await fetch(authorizeUrl, { redirect: 'manual' });
      const q = new URL(res.headers.get('location')!).searchParams;
      return handleCallback(deps, {
        tenantId, userId, sessionKey,
        code: q.get('code'), state: q.get('state'), error: q.get('error'),
      });
    };

    const a = await createTenant(t.db, 'rt5sevena');
    const b = await createTenant(t.db, 'rt5sevenb');
    const aOwner = await signIn(t, a);
    const bOwner = await signIn(t, b);

    // AMENDED (disclosed, per the backend fix round): this originally asserted the FIRST connect
    // (no id_token) still succeeds as 'connected' — correct against the pre-fix code this red
    // team report was filed against. The AppSec fix already merged ahead of this round (M-2,
    // `docs/review/32-appsec-drive.md`) closes RT5-07 more strongly than its own "store NULL"
    // fallback (§1.4): a grant with no usable identity claim is now REFUSED outright, exactly
    // like the `drive.file`-scope-refusal path, and no row is ever written for it — so the
    // original "connects, but with a NULL id" premise is inverted into "never connects at all".
    // The invariant below (no invented id, at most one live connection) still holds — vacuously,
    // since zero rows are ever created — which is a STRICTLY STRONGER outcome than the one this
    // test originally proved.
    const first = await connectSameGoogleAccount(a.id, aOwner.userId);
    assert.equal(first.kind, 'scope_refused',
      'a connect attempt with no usable identity claim (no id_token) must be refused outright '
      + '(M-2) rather than stored with an invented or NULL identity');
    const second = await connectSameGoogleAccount(b.id, bOwner.userId);
    assert.equal(second.kind, 'scope_refused', 'the same refusal applies independently to the second tenant');

    const liveRow = async (tenantId: string) => (await t.db.withTenant(tenantId, (tx) => tx.query<{
      external_account_id: string | null; status: string;
    }>(
      `SELECT external_account_id, status::text AS status FROM storage_accounts
        WHERE tenant_id=$1 AND kind='customer_drive'`, [tenantId]))).rows;

    const rowsA = await liveRow(a.id);
    const rowsB = await liveRow(b.id);

    for (const [label, rows] of [['A', rowsA], ['B', rowsB]] as const) {
      for (const row of rows) {
        assert.equal(row.external_account_id, null,
          `tenant ${label}'s account carries external_account_id='${row.external_account_id}', a `
          + 'value Google never sent: `driveConnect.ts` writes `tokenResp.idToken?.sub ?? '
          + 'randomUUID()`. A locally invented uuid in the column that keys '
          + '`storage_accounts_one_tenant_per_google_account` makes that unique index unfalsifiable '
          + '— it protects nothing and still looks enforced (§1.4\'s own fallback is NULL)');
      }
    }

    const live = [...rowsA, ...rowsB].filter((r) => r.status === 'active' || r.status === 'degraded');
    assert.ok(live.length <= 1,
      `${live.length} tenants now hold a LIVE connection to the same Google account — the state `
      + '§1.6 refuses ("החשבון הזה כבר מחובר לחשבון סוונלי אחר") and founder concern 7 calls out: '
      + `one Drive, one share-velocity budget, two customers' files (the second connect returned `
      + `'${second.kind}')`);
  });
});
