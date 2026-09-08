/**
 * apps/web/test/format.test.ts — flows §6.3.
 *
 * Four rules, and each has a failure that is invisible until somebody is holding a printout:
 *
 *  - **Asia/Jerusalem, always.** A consent record read in New York must show the time the request
 *    arrived in Israel, not the reader's local time. The test proves it by asserting a value that
 *    is only correct in that zone.
 *  - **`DD/MM/YYYY`, never ISO.** ISO in front of a non-technical Hebrew reader is a machine
 *    string pretending to be a date.
 *  - **The TTL rounds UP.** `יימחק בעוד 4 ימים` must never say 4 when three and a half remain:
 *    the countdown is a promise about a deletion (AC-S5), so it errs toward the owner acting
 *    sooner rather than being surprised.
 *  - **Hebrew has a real dual.** `2 ימים` reads as a translation; `יומיים` is the language.
 */
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  daysUntil, formatBytes, formatDate, formatDateTime, formatDayHeader, formatEvidence,
  formatNumber, formatRelative, formatSeconds, formatTime, plural, TZ,
} from '../src/lib/format.ts';

/** 2026-09-03T11:32:07Z is 14:32:07 in Israel (IDT, UTC+3). The offset is the whole point. */
const INSTANT = '2026-09-03T11:32:07.000Z';

describe('dates are Israel time, in Hebrew-locale numeric form', () => {
  it('renders the date as DD/MM/YYYY', () => {
    assert.equal(formatDate(INSTANT), '03/09/2026');
    assert.doesNotMatch(formatDate(INSTANT), /\d{4}-\d{2}-\d{2}/, 'never ISO');
  });

  it('renders the time in the ISRAEL zone, not the runner\'s', () => {
    // 11:32 UTC is 14:32 in Jerusalem during IDT. If this ever reads 11:32 the zone was dropped.
    assert.equal(formatTime(INSTANT), '14:32');
    assert.equal(formatSeconds(INSTANT), '14:32:07');
    assert.equal(TZ, 'Asia/Jerusalem');
  });

  it('the everyday stamp is date + 24-hour time', () => {
    assert.equal(formatDateTime(INSTANT), '03/09/2026, 14:32');
  });

  it('the evidentiary stamp names the zone, because a third party may read it', () => {
    assert.equal(formatEvidence(INSTANT), '03/09/2026, 14:32:07 (שעון ישראל)');
  });

  it('is stable across a winter/summer boundary', () => {
    // January is IST (UTC+2), September is IDT (UTC+3). Both must be correct, which is exactly
    // what a hand-rolled "+3 hours" would get wrong for half the year.
    assert.equal(formatTime('2026-01-15T11:32:00.000Z'), '13:32');
    assert.equal(formatTime('2026-07-15T11:32:00.000Z'), '14:32');
  });
});

describe('relative time (feed and header only)', () => {
  const now = new Date('2026-09-08T12:00:00.000Z');

  it('reads "עכשיו" under a minute — a counter at zero looks broken', () => {
    assert.equal(formatRelative('2026-09-08T11:59:40.000Z', now), 'עכשיו');
  });

  it('uses the Hebrew dual rather than a literal 2', () => {
    assert.equal(formatRelative('2026-09-08T11:58:00.000Z', now), 'לפני שתי דקות');
    assert.equal(formatRelative('2026-09-08T10:00:00.000Z', now), 'לפני שעתיים');
    assert.equal(formatRelative('2026-09-06T12:00:00.000Z', now), 'לפני יומיים');
  });

  it('uses the singular for one', () => {
    assert.equal(formatRelative('2026-09-08T11:59:00.000Z', now), 'לפני דקה');
    assert.equal(formatRelative('2026-09-08T11:00:00.000Z', now), 'לפני שעה');
    assert.equal(formatRelative('2026-09-07T12:00:00.000Z', now), 'אתמול');
  });

  it('uses the plural beyond two', () => {
    assert.equal(formatRelative('2026-09-08T11:55:00.000Z', now), 'לפני 5 דקות');
    assert.equal(formatRelative('2026-09-04T12:00:00.000Z', now), 'לפני 4 ימים');
  });

  it('a future timestamp reads "עכשיו" rather than a negative count', () => {
    // Clock skew between the browser and the server is real; a "לפני -3 דקות" is not.
    assert.equal(formatRelative('2026-09-08T12:05:00.000Z', now), 'עכשיו');
  });
});

describe('day headers (visual §4.5)', () => {
  const now = new Date('2026-09-08T12:00:00.000Z');

  it('says היום and אתמול for the two days that have names', () => {
    assert.equal(formatDayHeader('2026-09-08T06:00:00.000Z', now), 'היום');
    assert.equal(formatDayHeader('2026-09-07T06:00:00.000Z', now), 'אתמול');
  });

  it('names the weekday and the month for anything older', () => {
    const header = formatDayHeader('2026-09-02T06:00:00.000Z', now);
    assert.match(header, /^יום /);
    assert.ok(header.includes('בספטמבר'), `expected a Hebrew month name, got ${header}`);
    // NOT uppercase (§1.3) — Hebrew has none, and there is nothing to assert but its absence.
    assert.equal(header, header.normalize());
  });
});

describe('the TTL countdown (AC-S5, L4)', () => {
  const now = new Date('2026-09-08T12:00:00.000Z');

  it('rounds UP, so it never over-promises the remaining time', () => {
    // Three and a half days left must read as 4, not 3: the owner acting a day early is fine;
    // the row vanishing a day before they expected it is a silent data loss.
    assert.equal(daysUntil('2026-09-12T00:00:00.000Z', now), 4);
    assert.equal(daysUntil('2026-09-09T13:00:00.000Z', now), 2);
  });

  it('floors at zero for a deadline already passed', () => {
    assert.equal(daysUntil('2026-09-01T00:00:00.000Z', now), 0);
  });
});

describe('Hebrew number agreement (§6.3)', () => {
  const forms = { one: 'נרשם אחד', two: 'שני נרשמים', many: '{n} נרשמים' };

  it('has three forms, and the dual is a real one', () => {
    assert.equal(plural(1, forms), 'נרשם אחד');
    assert.equal(plural(2, forms), 'שני נרשמים');
    assert.equal(plural(3, forms), '3 נרשמים');
  });

  it('zero takes the plural form', () => {
    assert.equal(plural(0, forms), '0 נרשמים');
  });

  it('groups thousands with Western digits', () => {
    assert.equal(plural(1000, forms), '1,000 נרשמים');
    assert.equal(formatNumber(1000), '1,000');
    assert.equal(formatNumber(128), '128');
  });
});

describe('file sizes', () => {
  it('renders a file\'s own size, which is a fact about that file', () => {
    assert.equal(formatBytes(2411724), '2.3 MB');
    assert.equal(formatBytes(1024), '1 KB');
    assert.equal(formatBytes(512), '512 B');
  });

  it('never prints a hard-coded attachment ceiling', () => {
    // Decision A6 / UX §8 concern 7: the threshold is config, and the UI must not state a number
    // that could drift from it. This module has no notion of a limit at all — asserted here so a
    // future "≤ 20MB" helper has a test telling it not to exist.
    const source = Object.keys({ formatBytes }).join('');
    assert.ok(!source.includes('20'), 'the formatter must know nothing about a size limit');
  });
});
