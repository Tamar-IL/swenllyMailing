import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { firstWaveSize, inviteDelayMs } from '../../src/domain/import/waves.ts';

const C = { firstWaveMax: 100, firstWavePct: 10, holdHours: 24, perDayCap: 200 };
describe('import waves', () => {
  it('first wave is min(100, ceil 10%) and at least 1', () => {
    assert.equal(firstWaveSize(50, C), 5);
    assert.equal(firstWaveSize(1, C), 1);
    assert.equal(firstWaveSize(5000, C), 100);
    assert.equal(firstWaveSize(101, C), 11);
  });
  it('a first import holds 24h after the first wave, then paces by the daily cap', () => {
    const total = 1000;
    assert.ok(inviteDelayMs(99, total, true, C) < 3_600_000 * 2);
    assert.equal(inviteDelayMs(100, total, true, C), 24 * 3_600_000);
    assert.ok(inviteDelayMs(100 + 200, total, true, C) >= 24 * 3_600_000 + 86_400_000);
  });
  it('a later import has no hold and never exceeds the daily cap per day', () => {
    assert.equal(inviteDelayMs(0, 500, false, C), 0);
    const perDay = new Map<number, number>();
    for (let i = 0; i < 1000; i++) { const d = Math.floor(inviteDelayMs(i, 1000, false, C) / 86_400_000); perDay.set(d, (perDay.get(d) ?? 0) + 1); }
    assert.ok([...perDay.values()].every((n) => n <= 200));
  });
});
