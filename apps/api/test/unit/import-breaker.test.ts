import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { evaluateBreaker, type BreakerCounters } from '../../src/domain/import/breaker.ts';

const T = { bouncePct: 3, bounceMinSent: 30, objectionPct: 0.3, objectionMinEvents: 3 };
const c = (o: Partial<BreakerCounters>): BreakerCounters => ({ invitesSent: 0, bounces: 0, complaints: 0, notRequested: 0, declined: 0, ...o });

describe('import breaker boundaries (doc 20 section 2.7)', () => {
  it('100 invites: 2 objections no halt, 3 halt', () => {
    assert.deepEqual(evaluateBreaker(c({ invitesSent: 100, notRequested: 2 }), T), { halt: false });
    assert.deepEqual(evaluateBreaker(c({ invitesSent: 100, notRequested: 3 }), T), { halt: true, reason: 'objection' });
  });
  it('1000 invites: 3 (exactly 0.3%) no halt, 4 halt', () => {
    assert.equal(evaluateBreaker(c({ invitesSent: 1000, declined: 3 }), T).halt, false);
    assert.equal(evaluateBreaker(c({ invitesSent: 1000, declined: 4 }), T).halt, true);
  });
  it('5000 invites: 15 no halt, 16 halt', () => {
    assert.equal(evaluateBreaker(c({ invitesSent: 5000, complaints: 15 }), T).halt, false);
    assert.equal(evaluateBreaker(c({ invitesSent: 5000, complaints: 16 }), T).halt, true);
  });
  it('objections are the sum of not_requested, declined and complaints', () => {
    assert.deepEqual(evaluateBreaker(c({ invitesSent: 100, notRequested: 1, declined: 1, complaints: 1 }), T), { halt: true, reason: 'objection' });
  });
  it('bounces: 29 sent with 2 no evaluation; 30 sent 1 no halt; 30 sent 2 halt', () => {
    assert.equal(evaluateBreaker(c({ invitesSent: 29, bounces: 2 }), T).halt, false);
    assert.equal(evaluateBreaker(c({ invitesSent: 30, bounces: 1 }), T).halt, false);
    assert.deepEqual(evaluateBreaker(c({ invitesSent: 30, bounces: 2 }), T), { halt: true, reason: 'bounce' });
  });
  it('bounces at exactly 3% do not halt; above do', () => {
    assert.equal(evaluateBreaker(c({ invitesSent: 100, bounces: 3 }), T).halt, false);
    assert.equal(evaluateBreaker(c({ invitesSent: 100, bounces: 4 }), T).halt, true);
  });
  it('zero sent never divides', () => {
    assert.equal(evaluateBreaker(c({ notRequested: 5 }), T).halt, false);
  });
});
