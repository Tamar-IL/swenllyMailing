/** The scheduling hold: that it covers Shabbat and the festivals, and ends. (A window, not a ruling: see the module.) */
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { isRestDay, restUntil } from '../../src/lib/restTimes.ts';

const noon = (d: string): number => Date.parse(`${d}T12:00:00Z`);
describe('restTimes', () => {
  it('knows Saturday and the festival days of 5787', () => {
    for (const d of ['2026-12-26', '2026-09-12', '2026-09-13', '2026-09-21', '2026-09-26', '2026-10-03', '2027-04-22', '2027-04-28', '2027-06-11']) assert.equal(isRestDay(noon(d)), true, d);
    for (const d of ['2026-12-24', '2026-12-25', '2026-09-27', '2027-04-23', '2027-06-13']) assert.equal(isRestDay(noon(d)), false, d);
  });
  it('holds from before Friday\'s sunset to after Saturday\'s, winter and summer', () => {
    assert.equal(restUntil(new Date('2026-12-25T10:00:00Z')), null, 'Friday noon');
    const winter = restUntil(new Date('2026-12-25T14:00:00Z'))!;
    assert.ok(winter > new Date('2026-12-26T15:30:00Z') && winter < new Date('2026-12-26T17:00:00Z'), winter.toISOString());
    assert.equal(restUntil(winter), null, 'the end is free');
    assert.ok(restUntil(new Date(winter.getTime() - 1)), 'one millisecond earlier is not');
    const summer = restUntil(new Date('2027-07-02T16:30:00Z'))!;
    assert.ok(summer > new Date('2027-07-03T17:30:00Z') && summer < new Date('2027-07-03T19:00:00Z'), summer.toISOString());
  });
  it('a festival beside Shabbat is one wait', () => {
    // 11 June 2027 is a Friday festival: nothing leaves between the two days.
    const end = restUntil(new Date('2027-06-10T17:00:00Z'))!;
    assert.ok(end > new Date('2027-06-12T17:00:00Z'), end.toISOString());
  });
  it('never holds longer than four days, on any hour of three years', () => {
    for (let t = Date.parse('2026-01-01T00:00:00Z'); t < Date.parse('2029-01-01T00:00:00Z'); t += 3_600_000) {
      const u = restUntil(new Date(t)); if (u) assert.ok(u.getTime() > t && u.getTime() - t < 4 * 86_400_000);
    }
  });
});
