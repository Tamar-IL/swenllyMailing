/** apps/api/src/i18n/writing.he.ts — what the server says about a message that is still being written. */
/** The lint's "what · why · fix". `n` = parts begun and not finished; 0 = a designed message with nothing in it. */
export const LINT_UNFINISHED_HE = (n: number): string => (n === 0
  ? 'ההודעה עדיין ריקה. · אין מה לשלוח. · הוסיפו לפחות חלק אחד.'
  : `${n === 1 ? 'יש חלק אחד שלא הושלם' : `יש ${n} חלקים שלא הושלמו`}. · הנמענים לא היו מקבלים אותו. · השלימו את השדות שחסרים, או מחקו את החלק.`);

/** How many of the forgotten sample words are named; the rest are counted. */
export const SAMPLES_NAMED = 8;
export const LINT_SAMPLES_HE = (samples: readonly string[], places: number, refused: boolean): string => {
  const named = samples.slice(0, SAMPLES_NAMED).map((s) => `"${s}"`).join(', '), more = samples.length - SAMPLES_NAMED;
  return `${places === 1 ? 'נשאר בהודעה מקום אחד עם מילים לדוגמה מהעיצוב המוכן' : `נשארו בהודעה ${places} מקומות עם מילים לדוגמה מהעיצוב המוכן`}: ${named}${more > 0 ? ` ועוד ${more}` : ''}. · `
    + (refused
      ? 'הנמענים היו מקבלים אותן כמו שהן, ולכן אי אפשר לשלוח כך. · החליפו אותן, או מחקו את הקטע. אם אלה באמת המילים שלכם, כתבו אותן קצת אחרת.'
      : 'הנמענים יקבלו אותן כמו שהן. · החליפו אותן, או מחקו את הקטע.');
};

/** Beside the unsubscribe address in every preview. */
export const EXAMPLE_ADDRESS_HE = '(כתובת לדוגמה. כל נמען יקבל כאן כתובת אישית משלו.)';
