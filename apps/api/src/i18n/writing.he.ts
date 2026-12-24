/** apps/api/src/i18n/writing.he.ts — what the server says about a message that is still being written. */
/** The lint's "what · why · fix". `n` = parts begun and not finished; 0 = a designed message with nothing in it. */
export const LINT_UNFINISHED_HE = (n: number): string => (n === 0
  ? 'ההודעה עדיין ריקה. · אין מה לשלוח. · הוסיפו לפחות חלק אחד.'
  : `${n === 1 ? 'יש חלק אחד שלא הושלם' : `יש ${n} חלקים שלא הושלמו`}. · הנמענים לא היו מקבלים אותו. · השלימו את השדות שחסרים, או מחקו את החלק.`);
