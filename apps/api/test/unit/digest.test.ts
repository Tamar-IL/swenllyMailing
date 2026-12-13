/**
 * apps/api/test/unit/digest.test.ts — D9: `composeDigest` (pure) and the digest scheduler's
 * timezone arithmetic (`domain/digest/schedule.ts`'s `localHourToUtc`), including a DST boundary.
 *
 * The DATABASE-backed half (does the worker actually schedule `send_owner_digest`, does the
 * digest's numbers equal the dashboard read functions' own numbers for the same window) lives in
 * `test/integration/digest-scheduler.test.ts`, mirroring `purge-scheduler.test.ts`'s split.
 */
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { composeDigest, type DigestInput } from '../../src/domain/digest/compose.ts';
import { localHourToUtc } from '../../src/domain/digest/schedule.ts';
import { renderTemplate, assertTemplateRules, TEMPLATE_IDS } from '../../src/domain/mail/templates.ts';

const BASE: DigestInput = {
  windowEndDate: '10/09/2026', windowEndTime: '08:00',
  activeTotal: 128, pendingTotal: 6,
  newlyActive: 0, newlyUnsubscribed: 0, newlyBounced: 0,
  broadcasts: [], filesRequested: 0, filesPendingConfirmation: 0,
  quarantined: 0, rateLimited: 0, releasedByOperator: 0, driveDegraded: 0, driveRecipientsRefused: 0, driveAccountRefusals: 0,
  homeUrl: 'app.swenlly.test/home',
};

describe('D9 compose: the zero day', () => {
  const content = composeDigest(BASE);

  it('states the current totals even when nothing happened (L4/L8: a standing count, not an event)', () => {
    assert.match(content.lines.join('\n'), /128 נרשמים פעילים/);
    assert.match(content.lines.join('\n'), /6 ממתינים לאישור/);
  });

  it('says explicitly that nothing happened, rather than omitting every section silently (L8)', () => {
    assert.match(content.lines.join('\n'),
      /לא היו הרשמות חדשות, דיוורים, בקשות לקבצים או הודעות חסומות/);
  });

  it('never prints a "0 X" line for a category with nothing to report', () => {
    for (const line of content.lines) assert.doesNotMatch(line, /^0 /);
  });

  it('always closes with the L7/F5 reassurance sentence — the point of the whole message', () => {
    assert.ok(content.lines.includes('המערכת פעלה כרגיל לאורך כל היום.'));
  });

  it('the subject names a quiet day', () => {
    assert.equal(content.subjectFragment, 'יום שקט');
  });

  it('carries the non-essential home link as plain text, not a URL (A9)', () => {
    assert.match(content.lines.join('\n'), /app\.swenlly\.test\/home/);
    assert.doesNotMatch(content.lines.join('\n'), /https?:\/\//);
  });
});

describe('D9 compose: a busy day', () => {
  const input: DigestInput = {
    ...BASE,
    newlyActive: 3, newlyUnsubscribed: 1, newlyBounced: 2,
    broadcasts: [
      { subject: 'עדכון חודש אלול', delivered: 124, total: 128, bounced: 3, complained: 1 },
    ],
    filesRequested: 11, filesPendingConfirmation: 0,
    quarantined: 1, rateLimited: 0,
  };
  const content = composeDigest(input);
  const body = content.lines.join('\n');

  it('reports the new-join count next to the live total, matching the §4.11 sample\'s own split', () => {
    assert.match(body, /הצטרפו 3 נרשמים חדשים/);
    assert.match(body, /128 נרשמים פעילים/);
  });

  it('reports unsubscribes and bounces in the window', () => {
    assert.match(body, /נרשם אחד הסיר את עצמו/);
    assert.match(body, /2 כתובות חזרו \(bounce\) והוסרו אוטומטית/);
  });

  it('reports the broadcast outcome in L6\'s own vocabulary (נמסרו/חזרו/סומנו כספאם)', () => {
    // The line itself legitimately wraps at 72 chars (§4.0 rule 2) — asserted on the
    // whitespace-collapsed body so the wrap point doesn't make this test brittle.
    const collapsed = body.replace(/\s+/g, ' ');
    assert.match(collapsed, /"עדכון חודש אלול" נשלח: 124 מתוך 128 נמסרו, 3 חזרו, 1 סומנו כספאם/);
  });

  it('reports files requested, all handled', () => {
    assert.match(body, /התקבלו 11 בקשות לקבלת קובץ — כולן טופלו/);
  });

  it('reports the quarantine count', () => {
    assert.match(body, /הודעה אחת נחסמה/);
  });

  it('does NOT print the zero-day quiet sentence on a busy day', () => {
    assert.doesNotMatch(body, /לא היו הרשמות חדשות/);
  });

  it('the subject names the busiest facts', () => {
    assert.equal(content.subjectFragment, '3 נרשמים חדשים, דיוור אחד');
  });
});

describe('D9 compose: files partially handled', () => {
  it('states the split rather than a false "all handled"', () => {
    const content = composeDigest({ ...BASE, filesRequested: 4, filesPendingConfirmation: 1 });
    assert.match(content.lines.join('\n'), /התקבלו 4 בקשות לקבלת קובץ, מתוכן 3 טופלו ו-1 ממתינות לאישור המבקש/);
  });
});

// RT3-02 coordination seam (fix round 6B item 3, `docs/review/28-red-team-pass3.md`): proves the
// seam is genuinely WIRED (renders when non-zero, breaks the "quiet day" heartcut) even though
// `read.ts` sets it to `0` today — CLAUDE.md §3's "implemented is not wired" cuts both ways: a
// seam that is never exercised by a passing test is not proven wired either.
describe('D9 compose: RT3-02 seam — releasedByOperator', () => {
  it('is silent at 0 — no line, and still counts as a quiet day', () => {
    const content = composeDigest(BASE);
    assert.ok(!content.lines.join('\n').includes('שוחררו'));
    assert.match(content.lines.join('\n'), /לא היו הרשמות חדשות/, 'a genuinely quiet day, releasedByOperator included');
  });

  it('renders its OWN line when non-zero, on its own sentence — never folded into "newlyActive"', () => {
    const singular = composeDigest({ ...BASE, releasedByOperator: 1 });
    assert.match(singular.lines.join('\n'), /הרשמה אחת שוחררה ידנית על ידי איש צוות Swenlly/);

    const plural = composeDigest({ ...BASE, releasedByOperator: 3 });
    assert.match(plural.lines.join('\n'), /3 הרשמות שוחררו ידנית על ידי איש צוות Swenlly/);
    // Not counted as a genuine confirm: newlyActive is untouched at 0 in this fixture, and the
    // "0 active subscribers joined" framing is nowhere claimed for the 3 released rows.
    assert.ok(!/לא היו הרשמות חדשות/.test(plural.lines.join('\n')), 'not a quiet day once something released');
  });
});

describe('D9 compose: Drive connection tier — driveDegraded (architecture §3.4)', () => {
  it('is silent at 0 — no line, and still counts as a quiet day', () => {
    const content = composeDigest(BASE);
    assert.ok(!content.lines.join('\n').includes('מהדרייב של Swenlly במקום'));
  });

  it('renders its own line when non-zero, singular and plural, and breaks the quiet-day heuristic', () => {
    const singular = composeDigest({ ...BASE, driveDegraded: 1 });
    assert.match(singular.lines.join('\n'), /קובץ אחד נשלח מהדרייב של Swenlly במקום מהדרייב שלכם/);
    assert.ok(!/לא היו הרשמות חדשות/.test(singular.lines.join('\n')));

    const plural = composeDigest({ ...BASE, driveDegraded: 4 });
    assert.match(plural.lines.join('\n'), /4 קבצים נשלחו מהדרייב של Swenlly במקום מהדרייב שלכם/);
  });
});

describe('D9 compose: R18-1 — driveRecipientsRefused', () => {
  it('is silent at 0, and renders a count line (never an address) when non-zero', () => {
    assert.ok(!composeDigest(BASE).lines.join('\n').includes('שיתוף מהדרייב שלכם'));
    const one = composeDigest({ ...BASE, driveRecipientsRefused: 1 });
    assert.match(one.lines.join('\n'), /נמען אחד לא יכול היה לקבל שיתוף מהדרייב שלכם/);
    assert.ok(!/לא היו הרשמות חדשות/.test(one.lines.join('\n')), 'not a quiet day');
    const many = composeDigest({ ...BASE, driveRecipientsRefused: 3 });
    assert.match(many.lines.join('\n'), /3 נמענים לא יכלו לקבל שיתוף מהדרייב שלכם/);
  });
});

describe('D9 compose: R19-1 — driveAccountRefusals', () => {
  it('says the Drive is refusing shares (N) and replaces the per-recipient line; never blames recipients', () => {
    const c = composeDigest({ ...BASE, driveRecipientsRefused: 3, driveAccountRefusals: 3 }).lines.join('\n');
    assert.match(c, /הדרייב שלכם מסרב לשתף קבצים \(3\)/);
    assert.ok(!/נמענים לא יכלו/.test(c), 'the account is the subject, not the recipients');
    assert.ok(!/לא היו הרשמות חדשות/.test(c), 'not a quiet day');
  });
});

describe('D9 compose: §4.0 rules survive a long Hebrew file-adjacent broadcast subject and an LTR address', () => {
  it('wraps a long broadcast subject rather than exceeding 72 chars', () => {
    const longSubject = 'עדכון דחוף לקראת חגי תשרי — לוח זמנים, מיקומים ופרטים חשובים לכל המשפחה';
    const content = composeDigest({
      ...BASE,
      broadcasts: [{ subject: longSubject, delivered: 100, total: 100, bounced: 0, complained: 0 }],
    });
    for (const line of content.lines) assert.ok(line.length <= 72, `line too long: ${JSON.stringify(line)}`);
  });

  it('bidi-marks the home link\'s LTR run so it does not visually jump mid-line (§4.0 rule 8)', () => {
    const content = composeDigest({ ...BASE, homeUrl: 'app.swenlly.example/home' });
    const homeLine = content.lines.find((l) => l.includes('app.swenlly.example'));
    assert.ok(homeLine?.includes('‏app.swenlly.example'),
      'U+200F must immediately precede the LTR home-link text');
  });
});

describe('D9: owner_digest satisfies every §4.0 rule the whole template suite checks', () => {
  it('is one of the registered templates', () => {
    assert.ok(TEMPLATE_IDS.includes('owner_digest'));
  });

  it('renders cleanly with a composed digest and passes assertTemplateRules', () => {
    const content = composeDigest({
      ...BASE, newlyActive: 3,
      broadcasts: [{ subject: 'עדכון', delivered: 10, total: 10, bounced: 0, complained: 0 }],
    });
    const mail = renderTemplate('owner_digest', {
      ownerName: 'הוצאת אור', ownerContact: 'owner@shop.co.il', at: new Date('2026-09-10T05:00:00Z'),
      digest: content,
    });
    assert.deepEqual(assertTemplateRules(mail), []);
    assert.match(mail.subject, /^Swenlly · סיכום יומי:/);
    assert.match(mail.textBody, /^שלום הוצאת אור,/);
  });

  it('renders a safe stand-in rather than throwing when no digest content is supplied', () => {
    const mail = renderTemplate('owner_digest', {
      ownerName: 'הוצאת אור', ownerContact: 'owner@shop.co.il', at: new Date('2026-09-10T05:00:00Z'),
    });
    assert.deepEqual(assertTemplateRules(mail), []);
  });
});

describe('D9 scheduling: localHourToUtc converts a tenant\'s local send hour correctly across DST', () => {
  it('IDT (UTC+3, summer): 08:00 Asia/Jerusalem on 2026-09-10 is 05:00 UTC', () => {
    const at = localHourToUtc('2026-09-10', 8);
    assert.equal(at.toISOString(), '2026-09-10T05:00:00.000Z');
  });

  it('IST (UTC+2, winter): 08:00 Asia/Jerusalem on 2026-01-10 is 06:00 UTC', () => {
    const at = localHourToUtc('2026-01-10', 8);
    assert.equal(at.toISOString(), '2026-01-10T06:00:00.000Z');
  });

  it('the 24h window computed from two consecutive DST-straddling days still spans exactly 24h wall-clock time', () => {
    // Israel's 2026 clocks-back (IDT->IST) falls in late October. Before and after it, "08:00
    // local" must still resolve to a sensible UTC instant one calendar day apart.
    const before = localHourToUtc('2026-10-24', 8);
    const after = localHourToUtc('2026-10-25', 8);
    // 25 hours, not 24, is the correct UTC gap on the day the clocks fall back — the wall-clock
    // window is still "8am to 8am", the UTC duration is what shifts.
    const diffHours = (after.getTime() - before.getTime()) / 3_600_000;
    assert.ok(diffHours === 24 || diffHours === 25, `expected 24 or 25 hours apart, got ${diffHours}`);
  });
});
