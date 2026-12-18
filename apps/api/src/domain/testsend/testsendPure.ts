/**
 * apps/api/src/domain/testsend/testsendPure.ts — the test-send caps and the arithmetic behind them
 * (decision R3: 10 per day and 5 per hour, per tenant; the stricter of doc 20 and doc 21).
 *
 * The caps are constants on purpose, not configuration: a test send reaches only the owner, so the
 * cap is an abuse bound (a mail loop to one inbox), and a value an operator could raise is a value
 * that could be raised past the point of the bound. A test pins them.
 *
 * "Day" is the Asia/Jerusalem calendar day (the copy says "try again tomorrow"), computed from the
 * INJECTED clock; "hour" is the trailing 60 minutes. Both count `test_sends.requested_at`, so a
 * request that was queued and never sent still counts: the cap bounds requests, not deliveries.
 */
import { currentWindow } from '../broadcast/pace.ts';

export const TEST_SEND_PER_HOUR = 5;
export const TEST_SEND_PER_DAY = 10;
const HOUR_MS = 3_600_000;

export type TestSendUsage = {
  /** `requested_at` of every request in the trailing 24 hours, oldest first. */
  requestedAt: readonly Date[];
};

export type TestSendLimit =
  | { limited: false; hourRemaining: number; dayRemaining: number }
  | { limited: true; scope: 'hour' | 'day'; retryAt: Date; retryAfterMinutes: number; hourRemaining: number; dayRemaining: number };

/** The start of the Asia/Jerusalem day that `at` falls in (also the bound the DB query uses). */
export const dayStart = (at: Date): Date => currentWindow(at, 0).start;
export const hourStart = (at: Date): Date => new Date(at.getTime() - HOUR_MS);

export function evaluateLimit(usage: TestSendUsage, at: Date): TestSendLimit {
  const day = currentWindow(at, 0);
  const inDay = usage.requestedAt.filter((t) => t.getTime() >= day.start.getTime());
  const hStart = hourStart(at).getTime();
  const inHour = usage.requestedAt.filter((t) => t.getTime() > hStart);
  const dayRemaining = Math.max(0, TEST_SEND_PER_DAY - inDay.length);
  const hourRemaining = Math.max(0, TEST_SEND_PER_HOUR - inHour.length);
  const minutes = (to: Date) => Math.max(1, Math.ceil((to.getTime() - at.getTime()) / 60_000));

  // The day cap is checked first: it is the longer wait, and the owner is told the truer thing.
  if (dayRemaining === 0) return { limited: true, scope: 'day', retryAt: day.end, retryAfterMinutes: minutes(day.end), hourRemaining, dayRemaining };
  if (hourRemaining === 0) {
    // The slot that frees first is the oldest request still inside the trailing hour.
    const oldest = inHour[0]!;
    const retryAt = new Date(oldest.getTime() + HOUR_MS);
    return { limited: true, scope: 'hour', retryAt, retryAfterMinutes: minutes(retryAt), hourRemaining, dayRemaining };
  }
  return { limited: false, hourRemaining, dayRemaining };
}

/** First line of every test message (UX 9.5). */
export const TEST_NOTICE_HE = 'זו הודעת בדיקה — נשלחה רק אליכם.';
/** Subject prefix (UX 9.5): plain, not bracketed, because brackets flip in mixed-direction subjects. */
export const TEST_SUBJECT_PREFIX = 'בדיקה: ';
/** Setup step 4 with nothing to send: a built-in neutral text, so the owner still sees their sender name and footer. */
export const NEUTRAL_TEST_SUBJECT = 'מייל בדיקה מ-Swenlly';
export const NEUTRAL_TEST_BODY = 'זהו מייל בדיקה מ-Swenlly. כך ייראה דיוור שלכם: השם שלכם כשולח, ובתחתית — שורת ההסרה.';
/**
 * The removal token a test message's footer carries (critic 77 m-5). It used to be 26 letters "a": well-formed, so the
 * footer printed a removal address that LOOKED live, and a one-click header pointed at a real route that answered 200.
 * Now the token spells what it is, so the printed address reads as a sample (`...+unsub-testonlynotarealtokenherex@...`),
 * it is the grammar's own shape (26 chars of a-z2-7) so the footer renders exactly as a real one, and using it does
 * nothing: `handleUnsubscribe` answers it before any lookup, and the test message carries NO List-Unsubscribe headers.
 */
export const TEST_UNSUBSCRIBE_TOKEN = 'testonlynotarealtokenherex';
/** Said in the body of every test message, under the test notice. */
export const TEST_UNSUB_NOTE_HE = 'כתובת ההסרה שבתחתית ההודעה היא לדוגמה בלבד: אין לה השפעה, ואף אחד לא יוסר ממנה.';
