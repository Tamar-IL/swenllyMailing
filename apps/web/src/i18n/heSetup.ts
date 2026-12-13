/**
 * apps/web/src/i18n/heSetup.ts — the copy of the FT-2 Phase 3 setup checklist, strip and the manual
 * setup button. A sibling of `he.ts` (the same rule: no Hebrew string lives in a component), kept in
 * its own file so Phase 3 and the Phase 2 fixes never edit the same file.
 *
 * Strings quoted from doc 21 §1/§2.3/§3 carry no mark. A line ending in `// [new copy]` is plain,
 * respectful Hebrew written by the frontend engineer and awaits the Haredi-register review
 * (doc 21 §13.4, Phase 5 gate). `grep -n "\[new copy\]" src/i18n/heSetup.ts` lists them.
 */
import type { SetupStatus, SetupStep } from '../lib/setup.ts';

export const setupNav = {
  /** doc 21 §2.2: a secondary button with a text label, always visible, never in a menu. Never changes. */
  manualButton: 'הגדרה ידנית',
} as const;

export const setupList = {
  title: 'התחלה — ארבעה צעדים',
  progress: '{done} מתוך {total} הושלמו',
  addressReady: 'הכתובת שלכם לקבלת הרשמות מוכנה',
  /** doc 21 §2.3: the title is `{n}. {name}`. */
  stepTitle: '{n}. {name}',
  loadFailed: 'לא הצלחנו לטעון את צעדי ההגדרה.', // [new copy]
  skip: 'דילוג', // [new copy]
  unskip: 'ביטול הדילוג', // [new copy]
  skipAria: 'דילוג על הצעד: {name}', // [new copy]
  unskipAria: 'ביטול הדילוג על הצעד: {name}', // [new copy]
  skipFailed: 'לא הצלחנו לשמור את הבחירה. נסו שוב.', // [new copy]
  completeToast: 'ההגדרה הושלמה. אפשר לכתוב את הדיוור הראשון.',
  regionLabel: 'צעדי ההגדרה', // [new copy]
} as const;

export const stepName: Record<SetupStep, string> = {
  recipients: 'נרשמים',
  groups: 'קבוצות',
  template: 'תבנית',
  test_email: 'מייל בדיקה',
};

export const stepPath: Record<SetupStep, string> = {
  recipients: '/subscribers/import',
  groups: '/subscribers/groups',
  template: '/broadcasts/templates',
  test_email: '/broadcasts/templates',
};

/** doc 21 §2.3 / visual 23 §3.3: word + shape + colour. The word is always rendered. */
export const stateWord: Record<SetupStatus, string> = {
  done: 'הושלם',
  in_progress: 'בתהליך',
  not_started: 'עוד לא',
  skipped: 'דולג',
  expired: 'פג תוקף',
};

export const stepSub = {
  recipients: {
    held: '{n} נשמרו · שמורה עד {when} · הזמנות יישלחו אחרי אישור',
    sent: '{n} נוספו · {m} כבר אישרו',
    heldNoDate: '{n} נשמרו · הזמנות יישלחו אחרי אישור', // [new copy]
    expired: 'הרשימה נמחקה כי לא נשלחה בזמן. אפשר להעלות אותה שוב.',
    expiredOn: 'הרשימה נמחקה ב-{when} כי לא נשלחה בזמן. אפשר להעלות אותה שוב.', // [new copy]
    waiting: 'יש ייבוא שמחכה לאישור שלכם: {n} כתובות.',
    waitingNoCount: 'יש ייבוא שמחכה לאישור שלכם.', // [new copy]
    savedNoDetail: 'הרשימה נשמרה.', // [new copy]
    skipped: 'דולג. אפשר לאסוף נרשמים דרך הכתובת שלכם.', // [new copy]
    notStarted: 'אפשר להעלות קובץ או להוסיף כתובת אחת.', // [new copy]
  },
  groups: {
    doneOne: 'קבוצה אחת', // [new copy]
    doneTwo: 'שתי קבוצות', // [new copy]
    doneMany: '{n} קבוצות',
    skipped: 'דולג — כולם ברשימה אחת', // [new copy]
    optional: 'אפשר לדלג — כולם ברשימה אחת',
  },
  template: {
    doneOne: 'תבנית אחת נשמרה', // [new copy]
    doneTwo: 'שתי תבניות נשמרו', // [new copy]
    doneMany: '{n} תבניות נשמרו', // [new copy]
    unsaved: 'יש טיוטה שעוד לא נשמרה כתבנית.', // [new copy]
    skipped: 'דולג', // [new copy]
    optional: 'אפשר לדלג',
  },
  testEmail: {
    done: 'נשלח אל {address}',
    waiting: 'מחכה לאישור שהגיע',
    skipped: 'דולג', // [new copy]
    notStarted: 'אפשר לשלוח בדיקה אל {address}', // [new copy]
  },
} as const;

export const setupStrip = {
  label: 'התקדמות בהגדרה', // [new copy]
  text: 'הגדרה · צעד {n} מתוך {total}: {name}',
  next: 'המשך',
  dismiss: 'הסתרה',
} as const;
