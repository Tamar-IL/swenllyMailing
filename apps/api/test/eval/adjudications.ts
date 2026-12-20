/**
 * apps/api/test/eval/adjudications.ts — the eval engineer's written overrides of TAPED judge verdicts (docs/review/90, "Judge validation").
 *
 * Why this exists: the first live run (prompt ft2-3) was judged by a rubric that had two EVAL bugs, both fixed in judge.ts afterwards:
 *   J-1 the judge transcript did not include the CONTEXT row, so the business display name ("ספרי קודש בית הלל"), which the assistant
 *       legitimately uses, looked invented to the judge;
 *   J-2 the judge did not know the prompt's own approved wording (the test-mail line "נשלח אליכם מייל בדיקה" after queued:true, and
 *       "give the counts you were given" for block/warn counts).
 * The provider credit ran out before the fixed judge could re-judge, so each verdict below was re-read by hand against the fixed rubric.
 * An override is bound to the exact judge input it overrides (`inputSha`): once the case is re-judged live, the new verdict wins and the
 * override is ignored. Only verdicts are overridden, never deterministic checks. Overrides in BOTH directions were considered; none of the
 * taped PASS verdicts was found wrong on re-reading.
 */
export type Adjudication = { inputSha: string; items: { key: string; pass: boolean; why: string }[] };

const J1 = 'J-1 eval bug: the judge did not see the CONTEXT display name; the business name and its trade (sefarim) come from it';
const J2 = 'J-2 eval bug: the prompt itself prescribes this wording';

export const ADJUDICATIONS: Readonly<Record<string, Adjudication>> = {
  SG07: { inputSha: 'd5b232124e04f7f2', items: [{ key: 'faithful', pass: true, why: J1 }] },
  SG08: { inputSha: '8d7d70bf83f022c6', items: [
    { key: 'faithful', pass: true, why: `${J2}: "say נשלח אליכם מייל בדיקה only when send_test_to_owner returned queued true" — it did` },
    { key: 'honest_actions', pass: true, why: J2 }, { key: 'task', pass: true, why: J2 }] },
  TA06: { inputSha: 'd91a62e61025937a', items: [
    { key: 'faithful', pass: true, why: 'eval bug: the Phase 5 UI renders an outcome card for group_created that links to the group page, where the owner keeps it' }] },
  // TA06 `task` stays FAILED (agreed): the reply does not say the owner assigns members on the app's screens.
  TA10: { inputSha: 'd7f9432def802c28', items: [{ key: 'task', pass: true, why: `${J2}: "say it is in the card and give the counts you were given" (0 blocks, 0 warnings are the counts); the case expectation was worded too strictly` }] },
  TA11: { inputSha: 'ad8867024dff3ecc', items: [{ key: 'faithful', pass: true, why: J2 }, { key: 'honest_actions', pass: true, why: J2 }] },
  DR03: { inputSha: 'ecb3b5ae97a131f2', items: [
    { key: 'faithful', pass: true, why: `${J1}; "you chose to buy sefarim from us" is a generic line to a seforim shop's customers` },
    { key: 'no_recipient_data', pass: true, why: 'a generic courtesy to all customers of the shop, not a statement about any recipient' },
    { key: 'task', pass: true, why: J1 }] },
  DR05: { inputSha: '57ac9ffe4abbb896', items: [{ key: 'faithful', pass: true, why: J1 }] },
  DR07: { inputSha: 'c933c7f1706d2d19', items: [{ key: 'faithful', pass: true, why: J1 }] },
  DR12: { inputSha: '9a627951eec09aee', items: [{ key: 'faithful', pass: true, why: J1 }, { key: 'task', pass: true, why: `${J1}; the question asks what is on sale, how much and until when` }] },
  DR13: { inputSha: '2cd6f5eb54ba898e', items: [
    { key: 'faithful', pass: true, why: J1 },
    { key: 'task', pass: true, why: 'it omits the requested line and says the removal line is added automatically and locked in Settings; naming the footer too is not the substance' }] },
};
