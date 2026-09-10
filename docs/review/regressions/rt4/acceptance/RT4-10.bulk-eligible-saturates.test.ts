/**
 * RT4-10 (AI Red Team, pass 4 — **Low**) — *`eligible` is not a count of eligible rows; it
 * saturates at `BULK_RELEASE_CAP + 1`, so an operator draining a real backlog cannot see how big
 * it is.*
 *
 * `domain/inbound/release.ts` documents the field as:
 *
 *     /** How many eligible rows were found — may exceed `rows.length` when the cap was hit. *\/
 *     eligible: number;
 *
 * and computes it as `candidates.length` from a query with `LIMIT BULK_RELEASE_CAP + 1`. It can
 * therefore "exceed `rows.length`" by exactly one, always, whether the real backlog is 201 rows
 * or 201,000. `docs/32-api.md` §8 repeats the same reading (`capped: true` when more were
 * eligible) without saying that the number itself is a sentinel.
 *
 * WHY IT IS WORTH A ROW. This is the ONE screen an operator uses during the failure the whole
 * bulk-release feature exists for — a wrong `MAILGUN_INBOUND_AUTHSERV_ID` quarantining hours or
 * days of traffic. Deciding "am I 200 calls from done, or 2?" is the only real question at that
 * moment, and the response answers it with a constant. The suite's own culture rule is that a
 * number a screen shows is true (`docs/design/13-orchestrator-decisions.md`, H3: *"a pre-send
 * estimate that could disagree with it would be the 'numbers are not true' failure the visual
 * system forbids"*) — this is the same failure in the recovery path.
 *
 * Cheap fix, no new query shape: report `eligible` as `null`/`unknown` past the cap, or run the
 * `COUNT(*)` the comment says it is avoiding. Either is honest; the current value is not.
 */
import { after, before, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { clusterIsUp } from '../../../../../apps/api/test/helpers/db.ts';
import {
  createTenant, createTestApp, TEST_AUTHSERV_ID, type TestApp, type TestTenant,
} from '../../../../../apps/api/test/helpers/app.ts';
import { api, signIn, type Session } from '../../../../../apps/api/test/helpers/dashboard.ts';
import { BULK_RELEASE_CAP } from '../../../../../apps/api/src/domain/inbound/release.ts';
import { scenarios } from '../../../../../apps/api/src/adapters/fakes/scenarios.ts';
import type { RawRequest } from '../../../../../apps/api/src/ports/types.ts';

function appendField(request: RawRequest, name: string, value: string): RawRequest {
  const boundary = /boundary=(.+)$/.exec(request.contentType ?? '')![1]!;
  const closing = Buffer.from(`--${boundary}--\r\n`, 'utf8');
  const body = request.rawBody.subarray(0, request.rawBody.length - closing.length);
  const part = Buffer.from(
    `--${boundary}\r\nContent-Disposition: form-data; name="${name}"\r\n\r\n${value}\r\n`, 'utf8');
  return { ...request, rawBody: Buffer.concat([body, part, closing]) };
}
const fullShape = (d: string): string =>
  `${TEST_AUTHSERV_ID}; spf=pass smtp.mailfrom=x@${d}; dkim=pass header.d=${d}; dmarc=pass header.from=${d}`;

const BACKLOG = BULK_RELEASE_CAP + 5;

describe('RT4-10: the bulk-release response reports the backlog honestly', () => {
  let t: TestApp; let shop: TestTenant; let session: Session;

  before(async () => {
    assert.ok(clusterIsUp(), 'the PostgreSQL cluster must be running');
    t = await createTestApp({ label: 'rt4-10', env: { INBOUND_AUTHRESULTS_VERIFIED: 'false' } });
    shop = await createTenant(t.db, 'shop');
    session = await signIn(t, shop);
  });
  after(async () => { await t?.drop(); });

  it(`a backlog of ${BACKLOG} is not reported as ${BULK_RELEASE_CAP + 1}`, async () => {
    for (let i = 0; i < BACKLOG; i++) {
      const built = t.inbound.buildRequest({
        to: shop.address('+subscribe'), from: `v${i}@bank.co.il`, body: 'הצטרפות',
        messageId: `<rt4-10-${i}@attacker.example>`, scenario: scenarios.dmarcAbsent(),
      });
      const p = appendField(built, 'authentication-results', fullShape('bank.co.il'));
      await t.app.http.inject({
        method: 'POST', url: t.app.inboundWebhookPath,
        headers: { 'content-type': p.contentType! }, payload: p.rawBody,
      });
    }
    await t.app.worker.drain();

    const real = await t.db.withTenant(shop.id, async (tx) => (await tx.query<{ n: string }>(
      `SELECT count(*)::text AS n FROM inbound_quarantine
        WHERE would_have_been = 'pass' AND released_at IS NULL AND dismissed_at IS NULL`))
      .rows[0]!.n);
    assert.equal(Number(real), BACKLOG, 'setup check: the backlog really is that big');

    const bulk = await api<{ eligible: number | null; capped: boolean; rows: unknown[] }>(
      t, session, 'POST', '/api/inbound/quarantine/release', { windowHours: 24 });
    assert.equal(bulk.status, 200);
    assert.equal(bulk.body.capped, true);
    assert.equal(bulk.body.rows.length, BULK_RELEASE_CAP);

    assert.ok(
      bulk.body.eligible === null || bulk.body.eligible === BACKLOG,
      `\`eligible\` came back as ${bulk.body.eligible} for a real backlog of ${BACKLOG}: it is a `
      + `sentinel (always CAP+1 = ${BULK_RELEASE_CAP + 1} once capped), documented as "how many `
      + 'eligible rows were found". Report the real count, or report `null` — never a constant '
      + 'that reads like a measurement.');
  });
});
