/**
 * AC-F5 — "When the active Drive copy reaches the share cap, the system auto-duplicates to a new
 * copy and shares from it; **the requester always receives a working share**, and **no request
 * fails with a raw quota error** (simulated by forcing the quota-exceeded path)."
 *
 * The forcing is `scenarios.shareCap(n)`: `addViewer` succeeds n times PER EXTERNAL REF and then
 * throws `ShareQuotaExceededError` **forever for that ref** — exactly like a per-file quota, so
 * the rotation is genuinely exercised rather than mocked away (architecture §4.3).
 *
 * The two properties under test are different and both matter:
 *   - the MECHANISM works (two copies, the right share counts, the fresh copy carries the
 *     overflow, retire is not revoke);
 *   - **nobody sees it**. Every requester gets a normal delivery mail, and no reply anywhere
 *     contains a quota, an error or a Hebrew "שגיאה". A silently-wrong success is the failure
 *     mode this product is built against; so is a loudly-wrong one.
 *
 * WHAT THIS CANNOT PROVE: *when* Google actually raises the error, and whether it degrades
 * silently first. `docs/lessons.md` (backend spike) says the ~350 figure is not a number, and
 * architecture §3.4 lists the real threshold as a live spike. `shareCapSilent` below is the probe
 * for the degradation half, and it is a RISK PROBE, not a closed AC.
 */
import { after, before, beforeEach, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { clusterIsUp } from '../helpers/db.ts';
import { createTenant, createTestApp, type TestApp, type TestTenant } from '../helpers/app.ts';
import { deliverInbound } from '../helpers/inbound.ts';
import {
  copies, copyIntents, fileRecipients, makeSubscriber, seedStorageAccounts, shares, uploadTestFile,
} from '../helpers/files.ts';
import { auditRows } from '../helpers/assertAudit.ts';
import { scenarios } from '../../src/adapters/fakes/scenarios.ts';

const MB = 1_000_000;
const BIG = 50 * MB;                 // over the attachment ceiling, so the private-share lane runs
const CAP = 3;
const REQUESTERS = ['a@x.example', 'b@x.example', 'c@x.example', 'd@x.example'];

describe('AC-F5: the forced quota path rotates, and nobody sees it', () => {
  let t: TestApp; let shop: TestTenant;
  let fileId: string; let token: string;

  before(async () => {
    assert.ok(clusterIsUp(), 'the PostgreSQL cluster must be running: bash scripts/db-up.sh');
    t = await createTestApp({
      label: 'acf5',
      scenario: scenarios.shareCap(CAP),
      env: { RATE_LIMIT_SENDER: '500', RATE_LIMIT_SENDER_TENANT: '500', RATE_LIMIT_FILE: '500' },
    });
    await seedStorageAccounts(t.db);
    shop = await createTenant(t.db, 'shop');
    for (const email of REQUESTERS) await makeSubscriber(t.db, shop.id, email);
    const up = await uploadTestFile(t, shop, { name: 'big.pdf', sizeBytes: BIG });
    fileId = up.file.id; token = up.requestToken;

    for (const [i, email] of REQUESTERS.entries()) {
      await deliverInbound(t, {
        to: shop.address(`+file-${token}`), from: email, body: '', messageId: `<f5-${i}>`,
      });
    }
  });
  after(async () => { await t?.drop(); });

  it('exactly one rotation: two copies, one active', async () => {
    const all = await copies(t.db, shop.id, fileId);
    assert.equal(all.length, 2, 'never 3 (double-provisioned), never 1 (overshot)');
    assert.equal(all.filter((c) => c.state === 'active').length, 1);
    assert.equal(all.filter((c) => c.state === 'retired').length, 1);
  });

  it('the retired copy carries the cap and the fresh one carries the overflow', async () => {
    const all = await copies(t.db, shop.id, fileId);
    const retired = all.find((c) => c.state === 'retired')!;
    const active = all.find((c) => c.state === 'active')!;
    assert.equal(retired.shareCount, CAP, 'the first copy was filled to the provider\'s cap');
    assert.equal(active.shareCount, REQUESTERS.length - CAP, 'and the 4th requester landed on the new one');
    assert.notEqual(retired.externalId, active.externalId, 'a genuinely different provider object');
  });

  it('A5: retiring is NOT revoking — every earlier share still works', async () => {
    const rows = await shares(t.db, shop.id, fileId);
    assert.equal(rows.length, REQUESTERS.length, 'every requester ends with a grant');
    for (const row of rows) {
      assert.ok(row.permissionId, `${row.recipient} has no provider permission`);
      assert.equal(row.revokedAt, null, 'retire must never set revoked_at');
    }
    // And on the PROVIDER side: the retired object still lists its three viewers.
    const retired = (await copies(t.db, shop.id, fileId)).find((c) => c.state === 'retired')!;
    const obj = t.privateShare.objects.get(retired.externalId!)!;
    assert.equal(obj.viewers.size, CAP);
    for (const [, v] of obj.viewers) assert.equal(v.functional, true);
  });

  it('the requester always receives a WORKING share — every grant is functional', async () => {
    const all = await copies(t.db, shop.id, fileId);
    const rows = await shares(t.db, shop.id, fileId);
    for (const row of rows) {
      const copy = all.find((c) => c.id === row.copyId)!;
      assert.ok(
        t.privateShare.hasFunctionalGrant(
          { storageAccountId: '', externalId: copy.externalId! }, row.recipient),
        `${row.recipient}'s grant on ${copy.externalId} is not functional`);
    }
  });

  it('nobody sees a quota error — every reply is a normal delivery mail', async () => {
    for (const email of REQUESTERS) {
      const mail = t.outbound.to(email);
      assert.equal(mail.length, 1, `${email} should have exactly one reply`);
      assert.equal(mail[0]!.subject, 'הקובץ שביקשתם: big.pdf');
      assert.ok(/לקובץ|קובץ|שיתפנו/.test(mail[0]!.textBody), `${email} got no file language`);
    }
    const noisy = t.outbound.sent.filter((m) =>
      /quota|error|exceeded|שגיאה|תקלה|נכשל/i.test(`${m.subject}\n${m.textBody}`));
    assert.deepEqual(noisy.map((m) => m.to), [], 'no reply may leak the provider failure');
    assert.equal(t.outbound.sent.filter((m) => m.subject === 'לא הצלחנו לשלוח את הקובץ').length, 0,
      'and no request was refused');
  });

  it('one copy_intent per rotation, keyed on (file, from_copy, reason)', async () => {
    const intents = await copyIntents(t.db, shop.id, fileId);
    assert.equal(intents.filter((i) => i.reason === 'first_copy').length, 1);
    assert.equal(intents.filter((i) => i.reason === 'quota').length, 1);
    for (const i of intents) assert.equal(i.state, 'done');
  });

  it('the rotation is audited as its own decision, with the `עותק N` ordinal (UX §2.7)', async () => {
    const rotations = (await auditRows(t.db, shop.id)).filter((r) => r.action === 'file_copy.rotated');
    assert.equal(rotations.length, 2, 'the first provision and the quota rotation');
    const quota = rotations.find((r) => (r.detail as { reason?: string }).reason === 'quota')!;
    assert.ok(quota);
    assert.equal((quota.detail as { copyOrdinal?: number }).copyOrdinal, 2, 'this is `עותק 2`');
    assert.equal((quota.detail as { retiredShareCount?: number }).retiredShareCount, CAP);
    assert.equal((quota.detail as { retiredIsRevoked?: boolean }).retiredIsRevoked, false, 'A5, on the record');
  });

  it('the provider was never asked for more than the cap on any one object', async () => {
    for (const [id, obj] of t.privateShare.objects) {
      assert.ok(obj.grantCount <= CAP, `${id} overshot the provider cap with ${obj.grantCount}`);
    }
  });

  it('AC-F7: "who has received this file" lists all four, across both copies', async () => {
    const recipients = await fileRecipients(t.db, shop.id, fileId);
    assert.deepEqual(recipients.map((r) => r.recipient).sort(), [...REQUESTERS].sort());
    assert.deepEqual([...new Set(recipients.map((r) => r.laneId))], ['private_share']);
    assert.deepEqual([...new Set(recipients.map((r) => r.copyState))].sort(), ['active', 'retired']);
  });

  it('a repeat request from an EARLIER requester reuses their retired-copy share', async () => {
    t.outbound.reset();
    const before = await shares(t.db, shop.id, fileId);
    await deliverInbound(t, {
      to: shop.address(`+file-${token}`), from: REQUESTERS[0]!, body: '', messageId: '<f5-repeat>',
    });
    const after = await shares(t.db, shop.id, fileId);
    assert.equal(after.length, before.length,
      'A5 again: they can already open it, so we do not burn a seat on the fresh copy');
    assert.equal(t.outbound.to(REQUESTERS[0]!).length, 1, 'and they still get a reply');
  });
});

/**
 * `soft_threshold` is HEADROOM, never a ceiling (architecture §4.2). The engine must be correct
 * with the pre-emptive branch disabled entirely — the reactive branch is the real mechanism.
 */
describe('AC-F5: the pre-emptive threshold is headroom, and the engine is correct without it', () => {
  it('with SHARE_SOFT_THRESHOLD above the provider cap, the reactive branch still rotates', async () => {
    const t = await createTestApp({
      label: 'acf5head',
      scenario: scenarios.shareCap(2),
      env: {
        SHARE_SOFT_THRESHOLD: '1000000',   // effectively Infinity: never fires
        RATE_LIMIT_SENDER: '500', RATE_LIMIT_SENDER_TENANT: '500', RATE_LIMIT_FILE: '500',
      },
    });
    try {
      await seedStorageAccounts(t.db);
      const shop = await createTenant(t.db, 'headroom');
      const emails = ['h1@x.example', 'h2@x.example', 'h3@x.example'];
      for (const e of emails) await makeSubscriber(t.db, shop.id, e);
      const up = await uploadTestFile(t, shop, { name: 'head.pdf', sizeBytes: BIG });

      for (const [i, e] of emails.entries()) {
        await deliverInbound(t, {
          to: shop.address(`+file-${up.requestToken}`), from: e, body: '', messageId: `<f5h-${i}>`,
        });
      }

      assert.equal((await copies(t.db, shop.id, up.file.id)).length, 2);
      assert.equal((await shares(t.db, shop.id, up.file.id)).length, 3);
      for (const e of emails) assert.equal(t.outbound.to(e).length, 1);
    } finally { await t.drop(); }
  });

  it('with SHARE_SOFT_THRESHOLD BELOW the provider cap, it rotates pre-emptively instead', async () => {
    const t = await createTestApp({
      label: 'acf5pre',
      scenario: scenarios.shareCap(100),   // the provider would never refuse
      env: {
        SHARE_SOFT_THRESHOLD: '2',
        RATE_LIMIT_SENDER: '500', RATE_LIMIT_SENDER_TENANT: '500', RATE_LIMIT_FILE: '500',
      },
    });
    try {
      await seedStorageAccounts(t.db);
      const shop = await createTenant(t.db, 'preempt');
      const emails = ['p1@x.example', 'p2@x.example', 'p3@x.example'];
      for (const e of emails) await makeSubscriber(t.db, shop.id, e);
      const up = await uploadTestFile(t, shop, { name: 'pre.pdf', sizeBytes: BIG });

      for (const [i, e] of emails.entries()) {
        await deliverInbound(t, {
          to: shop.address(`+file-${up.requestToken}`), from: e, body: '', messageId: `<f5p-${i}>`,
        });
      }

      const all = await copies(t.db, shop.id, up.file.id);
      assert.equal(all.length, 2, 'the headroom branch fired before the provider ever refused');
      assert.equal(all.find((c) => c.state === 'retired')!.shareCount, 2);
      for (const e of emails) assert.equal(t.outbound.to(e).length, 1);
    } finally { await t.drop(); }
  });
});

/**
 * RISK PROBE, not a closed AC. `research/06 §6` records an open question: does the provider
 * degrade SILENTLY past the cap — accepting a grant that does not work? `shareCapSilent(n)`
 * models exactly that. We cannot detect it (the API says success), and this test documents that
 * honestly rather than pretending the reactive branch covers it.
 */
describe('AC-F5 risk probe: silent degradation past the cap is NOT detected', () => {
  it('records what actually happens today, so the live spike knows what to look for', async () => {
    const t = await createTestApp({
      label: 'acf5silent',
      scenario: scenarios.shareCapSilent(2),
      env: { RATE_LIMIT_SENDER: '500', RATE_LIMIT_SENDER_TENANT: '500', RATE_LIMIT_FILE: '500' },
    });
    try {
      await seedStorageAccounts(t.db);
      const shop = await createTenant(t.db, 'silent');
      const emails = ['s1@x.example', 's2@x.example', 's3@x.example'];
      for (const e of emails) await makeSubscriber(t.db, shop.id, e);
      const up = await uploadTestFile(t, shop, { name: 'silent.pdf', sizeBytes: BIG });

      for (const [i, e] of emails.entries()) {
        await deliverInbound(t, {
          to: shop.address(`+file-${up.requestToken}`), from: e, body: '', messageId: `<f5s-${i}>`,
        });
      }

      // No error was ever raised, so no rotation happened. That is the CORRECT behaviour for the
      // code as designed — the mechanism is reactive — and it is also the gap.
      assert.equal((await copies(t.db, shop.id, up.file.id)).length, 1,
        'no rotation, because the provider never said no');
      assert.equal((await shares(t.db, shop.id, up.file.id)).length, 3, 'we believe all three worked');

      const active = (await copies(t.db, shop.id, up.file.id))[0]!;
      const ref = { storageAccountId: '', externalId: active.externalId! };
      const functional = emails.filter((e) => t.privateShare.hasFunctionalGrant(ref, e));
      assert.deepEqual(functional, emails.slice(0, 2),
        'the third grant is NON-FUNCTIONAL on the provider and we cannot tell');

      // Stated as a test so it cannot be forgotten: if Google degrades silently, AC-F5's promise
      // ("the requester always receives a WORKING share") is not met by this design, and the
      // mitigation would have to be a conservative soft_threshold. Phase 9 must measure it.
      assert.equal(t.outbound.to(emails[2]!).length, 1,
        'the third requester was told the file is on its way, and it may not be');
    } finally { await t.drop(); }
  });
});
