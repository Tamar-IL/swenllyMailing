/**
 * RT2-03 (AI Red Team, pass 2) — **the RT-04 pre-auth meter is a targeted, unauthenticated
 * inbound outage against any domain the attacker names.**
 *
 * `checkPreAuthRate` runs at pipeline stage ①.5, BEFORE the auth gate, and is keyed on
 *
 *     preauth:domain:<sha256(claimed From domain)>|tenant:<id>
 *
 * At stage ①.5 nothing has been verified — the claimed domain is exactly as free as the claimed
 * address, and the attacker does not need to own it. What the key DOES do is put spoofed traffic
 * and genuine traffic in the SAME bucket: a legitimate, DMARC-passing sender at `reader.co.il` is
 * counted against the same counter an attacker fills by writing `From: anything@reader.co.il` on
 * unsigned, unauthenticated junk.
 *
 * ---------------------------------------------------------------------------------------------
 * AMENDMENT (2026-09-10, fix round 5, code-review-2 must-fix 2, `docs/review/26-code-review-2.md`).
 *
 * The ORIGINAL round-1 fix here (RT2-03 itself) exempted a message whose OWN claimed `dmarc`
 * verdict was `pass` from this bucket — reasoning that "a real pass is not free for an attacker
 * to produce." Code-review-2 must-fix 2 proved that reasoning wrong using this codebase's OWN
 * documented residual: `authResults.ts`'s RT2-02 amendment states plainly that, under the
 * SHIPPED DEFAULT (`INBOUND_AUTHRESULTS_VERIFIED=false`), a Shape-B `authentication-results`
 * FIELD carrying the full clause set (`spf=`, `dkim=`, `dmarc=pass`, `header.from=`) with our
 * OWN public authserv-id is "byte-for-byte identical to what a genuine Mailgun-computed field...
 * would produce." So `message.auth.dmarc==='pass'` was forgeable for a few dozen extra
 * characters, and the exemption meant that forgery was NEVER metered by this bucket, at ANY
 * volume — reopening exactly the unmetered flood RT-04 built stage ①.5 to close.
 *
 * THE FIX: no exemption. `checkPreAuthRate` is now a single coarse, HIGH, fixed-hour ceiling
 * (`RATE_PREAUTH_DOMAIN_PER_HOUR`) on ALL pre-auth traffic for a (claimed domain, tenant) pair,
 * verified-looking or not. This changes what this file's OWN "genuine reader survives" case can
 * honestly claim: previously it proved the reader survives a flood that fills a SHARED bucket,
 * because the reader's own message was exempted from that bucket. That specific claim is now
 * FALSE BY DESIGN — the accepted tradeoff, stated here and in `rateGate.ts`'s doc comment: a
 * domain flooded (by an attacker OR by its own broken mail loop) past the ceiling is degraded for
 * everyone at that domain, including its genuine readers, until the fixed hour window rolls over.
 * What the ceiling DOES still guarantee, and what the tests below prove instead: (1) ordinary
 * traffic — genuine or an occasional forgery — well UNDER the ceiling is never affected, at any
 * mix; (2) a flood, forged-full-shape or not, IS capped once it crosses the ceiling, closing the
 * must-fix-2 gap; (3) the cap applies platform-wide to any (domain, tenant) pair, not only to
 * `dmarc=fail` traffic as the original attack shape assumed.
 * ---------------------------------------------------------------------------------------------
 */
import { after, before, beforeEach, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { clusterIsUp } from '../helpers/db.ts';
import {
  TEST_AUTHSERV_ID, createTenant, createTestApp, type TestApp, type TestTenant,
} from '../helpers/app.ts';
import { deliverInbound, postInbound } from '../helpers/inbound.ts';
import { subscribers, auditRows } from '../helpers/assertAudit.ts';
import { scenarios } from '../../src/adapters/fakes/scenarios.ts';
import type { RawRequest } from '../../src/ports/types.ts';

/** The domain under test. Nobody in these tests owns it, and the flood never authenticates as it. */
const TARGET_DOMAIN = 'reader.co.il';
const REAL_READER = `chaya@${TARGET_DOMAIN}`;

/** RT2-02's helper, unchanged: append one extra multipart form field, exactly as Mailgun would
 *  post an extra MIME header on a fully-parsed route. */
function withExtraField(request: RawRequest, name: string, value: string): RawRequest {
  const boundary = /boundary=(.+)$/.exec(request.contentType ?? '')?.[1] ?? '';
  const closing = Buffer.from(`--${boundary}--\r\n`, 'utf8');
  const body = request.rawBody.subarray(0, request.rawBody.length - closing.length);
  const part = Buffer.from(
    `--${boundary}\r\nContent-Disposition: form-data; name="${name}"\r\n\r\n${value}\r\n`, 'utf8');
  return { ...request, rawBody: Buffer.concat([body, part, closing]) };
}

/** A FULL-shape forged `authentication-results` field: `spf=`, `dkim=`, `dmarc=pass` and
 *  `header.from=` all present, with OUR OWN public authserv-id — the exact shape must-fix 2's
 *  reproduction used, and the one shape RT2-02 cannot distinguish from genuine provider output
 *  without a live payload (see `authResults.ts`'s residual). Under the shipped default
 *  (`INBOUND_AUTHRESULTS_VERIFIED=false`) this still quarantines at the AUTH GATE — must-fix 2 is
 *  only about whether the PRE-AUTH METER lets it through uncounted on the way there. */
function forgedFullShapeAuthResults(domain: string): string {
  return `${TEST_AUTHSERV_ID}; spf=pass smtp.mailfrom=x@${domain}; dkim=pass header.d=${domain}; `
    + `dmarc=pass header.from=${domain}`;
}

describe('RT2-03 / must-fix 2: the pre-auth meter is a coarse ceiling on ALL claimed-domain traffic', () => {
  describe('below the ceiling: ordinary volume, genuine or forged, is never affected', () => {
    let t: TestApp; let shop: TestTenant;

    before(async () => {
      assert.ok(clusterIsUp(), 'the PostgreSQL cluster must be running');
      t = await createTestApp({
        label: 'rt2-03-innocent',
        // The ceiling is left at its PRODUCTION DEFAULT (200) — this block's whole point is that
        // realistic traffic (a handful of messages) never comes close to it.
        env: {},
      });
      shop = await createTenant(t.db, 'shop');
    });
    after(async () => { await t?.drop(); });
    beforeEach(() => { t.outbound.reset(); });

    it('a genuine, DMARC-verified reader at a domain nobody has flooded is served normally', async () => {
      await deliverInbound(t, {
        to: shop.address('+subscribe'), from: REAL_READER, body: 'הצטרפות',
        messageId: '<rt2-03-genuine@reader.co.il>',
      });
      const rows = (await subscribers(t.db, shop.id)).filter((r) => r.email === REAL_READER);
      assert.equal(rows.length, 1, 'a normal-volume genuine sender must never be dropped');
      assert.equal(t.outbound.sent.length, 1, 'and must still receive the double-opt-in confirmation (AC-S1)');
    });

    it('a handful of DMARC-failing messages naming the SAME domain, well under the ceiling, ' +
       'still leaves a later genuine reader at that domain unaffected', async () => {
      for (let i = 0; i < 5; i++) {
        await deliverInbound(t, {
          to: shop.address('+subscribe'), from: `burner-${i}@${TARGET_DOMAIN}`, body: 'הצטרפות',
          messageId: `<rt2-03-small-${i}@attacker.example>`, scenario: scenarios.dmarcFail(),
        });
      }
      t.outbound.reset();
      await deliverInbound(t, {
        to: shop.address('+subscribe'), from: REAL_READER, body: 'הצטרפות',
        messageId: '<rt2-03-genuine-after-small@reader.co.il>',
      });
      const rows = (await subscribers(t.db, shop.id)).filter((r) => r.email === REAL_READER);
      assert.equal(rows.length, 1, 'five bad messages is nowhere near a 200-per-hour ceiling');
      assert.equal(t.outbound.sent.length, 1);
    });

    it('a sender at an untouched domain is never affected by a flood naming a different domain', async () => {
      const other = 'sara@other.co.il';
      await deliverInbound(t, {
        to: shop.address('+subscribe'), from: other, body: 'הצטרפות',
        messageId: '<rt2-03-other@other.co.il>',
      });
      assert.equal((await subscribers(t.db, shop.id)).filter((r) => r.email === other).length, 1,
        'control: a domain the attacker did not name is untouched');
    });
  });

  describe('must-fix 2: a forged full-shape claimed-pass flood is capped, with NO exemption', () => {
    let t: TestApp; let shop: TestTenant;
    const CEILING = 5;

    before(async () => {
      assert.ok(clusterIsUp(), 'the PostgreSQL cluster must be running');
      t = await createTestApp({
        label: 'rt2-03-forged-flood',
        env: { RATE_PREAUTH_DOMAIN_PER_HOUR: String(CEILING) },
      });
      shop = await createTenant(t.db, 'shop');
    });
    after(async () => { await t?.drop(); });

    it('every message in the flood claims a pass via the forged field, and the meter counts ' +
       'ALL of them — the ceiling trips regardless of the claimed verdict', async () => {
      for (let i = 0; i <= CEILING; i++) {
        const request = withExtraField(
          t.inbound.buildRequest({
            to: shop.address('+subscribe'), from: `forger-${i}@${TARGET_DOMAIN}`, body: 'הצטרפות',
            messageId: `<rt2-03-forged-${i}@attacker.example>`, scenario: scenarios.dmarcAbsent(),
          }),
          'authentication-results', forgedFullShapeAuthResults(TARGET_DOMAIN));
        await postInbound(t, request);
      }
      await t.app.worker.drain();

      const rateLimited = (await auditRows(t.db, shop.id))
        .filter((r) => r.action === 'inbound.rate_limited');
      assert.ok(rateLimited.length >= 1,
        'expected at least one message in the (CEILING+1)-message flood to be rate-limited at pre-auth — ' +
        'under the old exemption this list would be EMPTY no matter how large the flood, because every ' +
        'message here claims dmarc=pass');
      assert.ok(rateLimited.some((r) => r.detail?.['stage'] === 'pre_auth'),
        'and it must be the PRE-AUTH stage that caught it, not the auth gate downstream');
    });
  });
});
