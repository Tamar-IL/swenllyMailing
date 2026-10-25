/**
 * Architecture §3.3 — "every one is required".
 *
 * A missing scenario means an acceptance criterion has no adversary, and that absence is
 * invisible: the suite stays green and the gap is discovered in production. This test iterates
 * the §3.3 table as DATA, so deleting a scenario fails the build.
 *
 * It also pins the two properties the fakes exist for: determinism (same seed, same output) and
 * the per-ref, permanent share cap that makes the AC-F5 rotation real rather than mocked.
 */
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { parseScenarioSpec, scenarios, seededRng } from '../../src/adapters/fakes/scenarios.ts';
import { createFakePrivateShare } from '../../src/adapters/fakes/fakePrivateShare.ts';
import { createFakeOutbound } from '../../src/adapters/fakes/fakeOutbound.ts';
import { systemClock } from '../../src/lib/clock.ts';
import { ShareQuotaExceededError, PayloadTooLargeError } from '../../src/lib/errors.ts';

/** The §3.3 table, transcribed. Adding a row here before implementing it fails the build. */
const REQUIRED = [
  'dmarcPass', 'dmarcFail', 'dmarcAbsent', 'dmarcHeaderOnly', 'dmarcHeaderInjected',
  'badSignature', 'staleTimestamp', 'replayedToken',
  'shareCap', 'shareCapSilent', 'copySlow', 'copyFailsOnce',
  'bounceHard', 'bounceSoft', 'complaint', 'attachmentTooLarge', 'sendBudgetExhausted',
  'zohoRequiresJsonApiAccept', 'providerOutage',
] as const;

describe('§3.3: every named scenario exists', () => {
  for (const name of REQUIRED) {
    it(`scenarios.${name} is implemented`, () => {
      assert.equal(typeof (scenarios as Record<string, unknown>)[name], 'function', `§3.3 requires ${name}`);
    });
  }
});

describe('scenario composition', () => {
  it('merges two scenarios without one silently resetting the other', () => {
    const s = parseScenarioSpec('dmarcFail,shareCap:3');
    assert.equal(s.inbound.dmarc, 'fail', 'the inbound half of dmarcFail survived');
    assert.equal(s.privateShare.shareCap, 3, 'the share cap survived');
  });

  it('throws on an unknown name rather than falling back to the happy path', () => {
    assert.throws(() => parseScenarioSpec('dmarcFale'), /unknown provider scenario/);
  });
});

describe('determinism', () => {
  it('the same seed produces the same sequence', () => {
    const a = seededRng('abc');
    const b = seededRng('abc');
    const c = seededRng('abd');
    const seqA = [a(), a(), a()];
    assert.deepEqual(seqA, [b(), b(), b()]);
    assert.notDeepEqual(seqA, [c(), c(), c()]);
  });
});

describe('shareCap models a PER-FILE quota, not a global counter', () => {
  const account = { id: '00000000-0000-0000-0000-000000000001', rootFolderId: 'root' };
  const blob = { key: 'sha256/x', sizeBytes: 1, sha256: 'x' };

  it('throws forever for the ref that hit the cap, and not for a fresh one', async () => {
    const share = createFakePrivateShare({ clock: systemClock, scenario: scenarios.shareCap(2) });
    const first = await share.upload({ blob, name: 'f.pdf', folder: 'root', account });

    await share.addViewer(first, 'a@x.example');
    await share.addViewer(first, 'b@x.example');
    await assert.rejects(share.addViewer(first, 'c@x.example'), ShareQuotaExceededError);
    // Still throwing — a per-file quota does not reset.
    await assert.rejects(share.addViewer(first, 'd@x.example'), ShareQuotaExceededError);

    const second = await share.copy(first, 'f.pdf');
    const granted = await share.addViewer(second, 'c@x.example');
    assert.ok(granted.permissionId, 'a fresh copy takes grants again — this is what rotation buys');
  });

  it('a repeated grant to the same address is a no-op, not a second grant', async () => {
    const share = createFakePrivateShare({ clock: systemClock, scenario: scenarios.shareCap(1) });
    const ref = await share.upload({ blob, name: 'f.pdf', folder: 'root', account });
    const one = await share.addViewer(ref, 'a@x.example');
    const two = await share.addViewer(ref, 'A@X.example');
    assert.equal(one.permissionId, two.permissionId);
  });

  it('shareCapSilent accepts past the cap but the grant does not work (the research/06 §6 probe)', async () => {
    const share = createFakePrivateShare({ clock: systemClock, scenario: scenarios.shareCapSilent(1) });
    const ref = await share.upload({ blob, name: 'f.pdf', folder: 'root', account });
    await share.addViewer(ref, 'a@x.example');
    await share.addViewer(ref, 'b@x.example');           // accepted…
    assert.equal(share.hasFunctionalGrant(ref, 'a@x.example'), true);
    assert.equal(share.hasFunctionalGrant(ref, 'b@x.example'), false, '…but non-functional');
  });
});

describe('outbound scenarios', () => {
  it('attachmentTooLarge raises the typed error the lane selector branches on', async () => {
    const out = createFakeOutbound({ clock: systemClock, scenario: scenarios.attachmentTooLarge(1000) });
    await assert.rejects(out.send({
      to: 'a@x.example', fromName: 'x', fromAddress: 'no-reply@mg.test', replyTo: 'r@mg.test',
      subject: 's', textBody: 'b',
      attachments: [{ filename: 'f.pdf', contentType: 'application/pdf', content: Buffer.alloc(2000) }],
    }), PayloadTooLargeError);
  });

  it('bounceHard queues a hard-bounce delivery event for the send', async () => {
    const out = createFakeOutbound({ clock: systemClock, scenario: scenarios.bounceHard() });
    await out.send({
      to: 'a@x.example', fromName: 'x', fromAddress: 'no-reply@mg.test', replyTo: 'r@mg.test',
      subject: 's', textBody: 'b',
    });
    assert.deepEqual(out.pendingEvents().map((e) => e.type), ['hard_bounce']);
  });
});
