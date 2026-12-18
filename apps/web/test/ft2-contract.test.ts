/**
 * apps/web/test/ft2-contract.test.ts — the fixture checker (`helpers/contract.ts`) is itself tested:
 * it ACCEPTS answers recorded from the real API and REFUSES each kind of fixture that let a bad
 * test go green before (lesson 75-2: a mock carried `owner_inactive` where the DB wrote something
 * else; a gate that has never been seen to fail has not been tested).
 */
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { broadcastSummaryFixture, checkFixture, serverPauseReasons } from './helpers/contract.ts';

const recorded = (name: string): unknown =>
  JSON.parse(readFileSync(fileURLToPath(new URL(`./fixtures/recorded/${name}`, import.meta.url)), 'utf8'));
const B = '5e40d401-92f2-48d0-b2fe-200cb25db77c';

describe('the checker accepts what the real API answered', () => {
  it('setup (a tenant with a test send waiting), the broadcast list, report and review of a paused broadcast', () => {
    checkFixture('GET', '/api/setup', recorded('setup-pending-test.json'));
    checkFixture('GET', '/api/broadcasts', recorded('broadcasts-list-paused.json'));
    checkFixture('GET', `/api/broadcasts/${B}`, recorded('broadcast-report-paused.json'));
    checkFixture('GET', `/api/broadcasts/${B}/review`, recorded('broadcast-review-paused.json'));
  });

  it('the real /api/auth/me carries assistantEnabled (always false before Phase 4), and the recorded rows carry the server\'s pause fields', () => {
    const me = recorded('me.json') as { tenant: { assistantEnabled: unknown } };
    assert.equal(me.tenant.assistantEnabled, false);
    const review = recorded('broadcast-review-paused.json') as Record<string, unknown>;
    assert.equal(review['resumable'], true);
    assert.equal(typeof review['alreadyReceived'], 'number');
    assert.equal(typeof review['remaining'], 'number');
  });

  it('the recorded pause is one the writer can write, and the writer list is read from the migration', () => {
    const reasons = serverPauseReasons();
    for (const r of ['owner_inactive', 'operator', 'audience_changed', 'audience_empty', 'audience_group_unusable', 'audience_unchosen']) {
      assert.ok(reasons.includes(r), r);
    }
    assert.ok(reasons.length >= 6);
  });
});

describe('the checker refuses what the server cannot send', () => {
  const setup = () => structuredClone(recorded('setup-pending-test.json')) as { setup: { steps: Record<string, unknown>[]; [k: string]: unknown } };
  const refuses = (run: () => void, why: RegExp) => assert.throws(run, why);

  it('a pause reason the DB CHECK forbids', () => {
    refuses(() => checkFixture('GET', '/api/broadcasts', { rows: [broadcastSummaryFixture({ status: 'paused', pausedReason: 'unknown' })] }), /not a value the server writes/);
  });
  it('a paused broadcast with no reason, and a reason on a broadcast that is not paused', () => {
    refuses(() => checkFixture('GET', `/api/broadcasts/${B}`, broadcastSummaryFixture({ id: B, status: 'paused', pausedReason: null })), /status paused with no reason/);
    refuses(() => checkFixture('GET', `/api/broadcasts/${B}`, broadcastSummaryFixture({ id: B, status: 'draft', pausedReason: 'operator' })), /not paused/);
    refuses(() => checkFixture('GET', `/api/broadcasts/${B}/review`, { id: B, status: 'paused', resumable: true, alreadyReceived: 0, remaining: 0 }), /always carries its reason/);
  });
  it('an invented key, a wrong type and an unknown status', () => {
    refuses(() => checkFixture('GET', '/api/broadcasts', { rows: [broadcastSummaryFixture({ nonsense: 1 })] }), /does not send this key/);
    refuses(() => checkFixture('GET', '/api/broadcasts', { rows: [broadcastSummaryFixture({ recipientCount: '3' })] }), /expected number/);
    refuses(() => checkFixture('GET', '/api/broadcasts', { rows: [broadcastSummaryFixture({ status: 'queued' })] }), /not one of/);
  });
  it('a setup answer whose derived fields disagree with its rows, and one missing a required key', () => {
    const wrongCount = setup(); wrongCount.setup['completedCount'] = 3;
    refuses(() => checkFixture('GET', '/api/setup', wrongCount), /completedCount/);
    const wrongNext = setup(); wrongNext.setup['nextStep'] = 'test_email';
    refuses(() => checkFixture('GET', '/api/setup', wrongNext), /nextStep/);
    const missing = setup(); delete missing.setup.steps[0]!['latestName'];
    refuses(() => checkFixture('GET', '/api/setup', missing), /missing/);
    const badStatus = setup(); badStatus.setup.steps[1]!['status'] = 'finished';
    refuses(() => checkFixture('GET', '/api/setup', badStatus), /not one of/);
  });
  it('the setup mode fields (Phase 4): the two values the server sends are accepted, any other is refused', () => {
    const ok = setup(); ok.setup['mode'] = 'manual'; ok.setup['lastMode'] = null;
    checkFixture('GET', '/api/setup', ok);
    checkFixture('PATCH', '/api/setup/mode', ok);
    const bad = setup(); bad.setup['mode'] = 'chat';
    refuses(() => checkFixture('GET', '/api/setup', bad), /not one of/);
  });
  it('a path with no rule is not checked (the checker is not a global gag)', () => {
    checkFixture('GET', '/api/home', { anything: true });
  });
});
