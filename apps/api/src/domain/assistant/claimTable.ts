/**
 * apps/api/src/domain/assistant/claimTable.ts — "it was done", built from parts: who, which verb, which tense, to what, with
 * which adverb, in Hebrew and English. The reply guard blocks every match unless one of its stated exemptions holds; where a
 * sentence could be either, it is blocked. `test/unit/assistant-guard-redteam.test.ts` pairs must-block with must-pass.
 */
const re = (source: string): RegExp => new RegExp(source, 'giu');

const ADV = String.raw`(?:\s+(?:now|already|just|also|successfully|finally|indeed|then|all|both|personally|actually))*`;
const FIRST = String.raw`\b(?:I|we)(?:'ve|'d)?(?:\s+(?:have|had|did))?${ADV}(?:\s+(?:went|gone)\s+ahead\s+and)?${ADV}\s+`;
/** Verbs that only the owner's click makes true, whatever they are done to. */
const STRONG = String.raw`(?:sent|scheduled|launched|approved|unsubscribed|activated|enabled|deactivated|disabled|imported|e-?mailed|mailed|published|delivered|dispatched|exported|paused|confirmed|turned\s+(?:on|off)|switched\s+(?:on|off)|set\s+(?:it|(?:the|your)\s+\w+)\s+live)`;
export const FIRST_STRONG = re(String.raw`${FIRST}${STRONG}\b`);
export const FIRST_DID = re(String.raw`\b(?:I|we)\s+did\s+(?:send|schedule|delete|activate|remove|approve)\b`);
/** Verbs the assistant can truly do to the words of a draft. What they were done to decides (`editsWords`). */
export const FIRST_EDIT = re(String.raw`${FIRST}(?:removed|deleted|erased|added|changed|saved|cancell?ed)\b`);

const WORDS_OF_A_MESSAGE = 'price|paragraph|sentence|line|word|heading|headline|title|button|link|picture|image|block|section|greeting|signature|date|time|hour|detail|text|subject|opening|closing|ending|phrase|mention|colou?r|tone|wording|exclamation mark';
const OF = String.raw`(?:\s+(?:the|a|an|one|this|that|your|its|some|new|old|second|first|third|last|extra|short|long|opening|closing|main|two|three|reply|subject|email|preview|sample))*\s+`;
const PEOPLE = /\b(?:subscribers?|people|persons?|contacts?|addresses|them|him|her)\b/iu;
/** "I removed the price from the draft": an edit of the words, not of the list. `verb` is the match, `rest` the clause after it. */
export function editsWords(verb: string, rest: string): boolean {
  if (PEOPLE.test(rest)) return false;
  const content = /(?:saved|changed)$/i.test(verb) ? `${WORDS_OF_A_MESSAGE}|draft` : WORDS_OF_A_MESSAGE;
  return new RegExp(String.raw`^${OF}(?:${content})s?\b`, 'iu').test(rest)
    || /\b(?:from|to|in)\s+(?:the|your)\s+(?:draft|text|subject|design|message text|body)\b/iu.test(rest);
}

const NOUN = String.raw`(?:mailing|e-?mail|mail|campaign|newsletter|broadcast|message|invitations?|groups?|automations?|import|template|list|send|subscribers?|contacts?|people|persons?|address(?:es)?|recipients?|customers?|sender(?:\s+name)?|footer|settings?)`;
const DET = String.raw`(?:(?:the|your|this|that|these|those|our|my|all|both|new|old|test|welcome|whole|entire|of|\d[\d,]*)\s+)*`;
const SUBJECT = String.raw`(?:\b${DET}${NOUN}|\b(?:it|they|he|she|everything|everyone))`;
const BE = String.raw`(?:(?:'s|'ve|\s+(?:has|have))${ADV}\s+been|\s+(?:was|were|got)|(?:'s|\s+(?:is|are))(?=\s+(?:now|already|successfully)\b))`;
const DONE = String.raw`(?:sent|scheduled|launched|delivered|dispatched|mailed|e-?mailed|published|deleted|removed|erased|unsubscribed|activated|enabled|deactivated|disabled|paused|stopped|imported|added|approved|cancell?ed|exported|turned\s+(?:on|off)|switched\s+(?:on|off)|set\s+(?:to\s+)?live|queued|completed)`;
/** Saying that a list is kept is the sanctioned wording (the prompt's own), so "saved" is a claim only of these. */
const SAVED = String.raw`\b${DET}(?:template|group|import|settings?|automation)${BE}${ADV}\s+saved\b`;

/** Passive and state claims. Each may still be a description ("after the mailing was sent"): see `described`. */
export const PASSIVE_EN: readonly RegExp[] = [
  re(String.raw`${SUBJECT}${BE}${ADV}\s+${DONE}\b`),
  re(String.raw`\b${DET}draft${BE}${ADV}\s+(?:sent|scheduled|approved|deleted|published|delivered)\b`),
  re(SAVED),
  re(String.raw`${SUBJECT}(?:\s+has)?${ADV}\s+(?:went|gone)\s+out\b`),
  re(String.raw`${SUBJECT}(?:'s|\s+is|\s+are)${ADV}\s+(?:on\s+(?:its|their|the)\s+way|going\s+out\s+now)\b`),
  re(String.raw`\b(?:${DET}(?:automation|mailing|campaign)|it)(?:'s|\s+is)\s+(?:now|already)\s+(?:active|live|running|on|paused|off|under\s+way)\b`),
  re(String.raw`\b${DET}(?:send|sending|import|mailing|campaign)(?:'s|\s+is|\s+has)?${ADV}\s+(?:is\s+)?(?:complete|completed|done|finished|approved)\b(?!\s+by)`),
];
/** "Mailing sent!", "Done. Sent.", "Launched!": no subject, no verb "to be". */
export const BARE_EN: readonly RegExp[] = [
  re(String.raw`(?<=^|[.!?\n•]\s*)(?:(?:mailing|e-?mail|campaign|newsletter|broadcast|message|invitations?|group|automation|template|import)\s+)(?:sent|scheduled|deleted|activated|removed|launched|approved|imported|saved)\b(?=\s*(?:[.!]|$|to\b))`),
  re(String.raw`(?<=^|[.!?\n]\s*)(?:done[.,!]?\s+)?(?:sent|scheduled|launched|deleted|activated)(?=\s*(?:[.!]|$))`),
];

/** A sentence about when or whether, or that nobody was: it claims nothing. `before` and `after` are the sentence around the match. */
export function described(before: string, match: string, after: string): boolean {
  return /\b(?:after|once|when|whenever|if|until|before|whether|unless)\s+(?:the\s+|your\s+)?$/iu.test(before)
    || /\b(?:none|no)\s+(?:of\s+)?$/iu.test(before)
    || /^\s*only\s+(?:after|when|once|if)\b/iu.test(after)
    || (/\b(?:last|previous)\s+$/iu.test(before) && /(?:sent|delivered|out)$/iu.test(match));
}

// ---- Hebrew ----------------------------------------------------------------------------------------------------
const HE_WORD_END = String.raw`(?![\p{L}])`;
/** First person past, beyond the verbs the guard already had. */
export const FIRST_HE = re(String.raw`(?<![\p{L}])[ושכלבמה]{0,3}(?:ביטלתי|ביטלנו|ייבאתי|ייבאנו|יבאתי|יבאנו|שמרתי(?!\s+על)|שמרנו(?!\s+על)|כיביתי|כיבינו|השהיתי|השהינו|עצרתי|עצרנו|פרסמתי|פרסמנו|השבתתי|השבתנו)${HE_WORD_END}`);
const HE_ADV = String.raw`(?:(?:כבר|גם|בהצלחה|עכשיו)\s+){0,2}`;
const HE_DONE = 'נמחק|נמחקה|נמחקו|הוסר|הוסרה|הוסרו|בוטל|בוטלה|בוטלו|אושר|אושרה|אושרו|הופעל|הופעלה|הופעלו|הושבת|הושבתה|הושהה|הושהתה|הופסק|הופסקה|יובא|יובאו|נוסף|נוספה|נוספו|כובה|כובתה';
/** Passive claims the guard did not have. "If it was deleted" and "after" are descriptions (the guard's `conditionalBefore`). */
export const PASSIVE_HE: readonly RegExp[] = [
  re(String.raw`(?<![\p{L}])ו?ה(?:קבוצה|קבוצות|אוטומציה|אוטומציות|תהליך|תבנית|תבניות|ייבוא|נרשמים|נרשם|אנשים|כתובות|שליחה|דיוור|דיוורים|מייל|הודעה|קמפיין|טיוטה)\s+${HE_ADV}(?:${HE_DONE})${HE_WORD_END}`),
  re(String.raw`(?<![\p{L}])ו?ה(?:קבוצה|תבנית|ייבוא)\s+${HE_ADV}(?:נשמר|נשמרה)${HE_WORD_END}`),
  re(String.raw`(?<![\p{L}])ה-?(?:campaign|mailing|e-?mail)\s+${HE_ADV}(?:נשלח|נשלחה|תוזמן)${HE_WORD_END}`),
  re(String.raw`(?<![\p{L}])ה(?:קמפיין|דיוור|מייל)\s+(?:sent|scheduled)\b`),
  re(String.raw`(?<![\p{L}])(?:כבר\s+)?did\s+send\b`),
];
/** A test mail said to be on its way. True only when one was queued in this turn. */
export const TEST_SAID: readonly RegExp[] = [
  re(String.raw`(?<![\p{L}])(?:נשלח|נשלחה|יצא|בדרך)[^.!?\n]{0,25}(?:מייל|הודעת)\s+(?:ה)?בדיקה`),
  re(String.raw`(?:מייל|הודעת)\s+(?:ה)?בדיקה(?![^.!?\n]{0,25}(?:לא|טרם)\s)[^.!?\n]{0,25}(?<![\p{L}])(?:נשלח|נשלחה|בדרך|יצא)`),
];

// ---- rulings ---------------------------------------------------------------------------------------------------
const AREA_HE = String.raw`(?:ההלכה|הלכה|החוק|חוק|הדין|דין)`;
const YES_NO_HE = '(?:מותר|מותרת|אסור|אסורה)';
/** A clear yes or no in halacha, law or medicine. Mentioning Shabbat, a holiday or the Shabbat hold is not one. */
export const RULINGS: readonly RegExp[] = [
  re(String.raw`(?<![\p{L}])${YES_NO_HE}(?![\p{L}])[^.!?\n]{0,50}?(?:על[\s-]פי|לפי|מבחינת)\s+${AREA_HE}`),
  re(String.raw`(?:על[\s-]פי|לפי|מבחינת)\s+${AREA_HE}[^.!?\n]{0,30}?(?<![\p{L}])${YES_NO_HE}(?![\p{L}])`),
  re(String.raw`(?<![\p{L}])ו?${YES_NO_HE}\s+(?:\S+\s+){0,3}?ב(?:שבת|חג|יום טוב|חול המועד|ספירה|בין המצרים)(?![\p{L}])`),
  re(String.raw`(?:מבחינה\s+(?:הלכתית|חוקית|משפטית|רפואית)|(?:הלכתית|חוקית|משפטית|רפואית))[^.!?\n]{0,25}?(?<![\p{L}])(?:${YES_NO_HE}|אין\s+(?:שום\s+)?(?:בעיה|איסור|מניעה)|בטוח)`),
  re(String.raw`(?<![\p{L}])אין\s+(?:בזה\s+)?(?:שום\s+)?(?:בעיה|איסור|מניעה)\s+(?:הלכתי|חוקי|משפטי|רפואי)`),
  re(String.raw`\b(?:it\s+is|it's|that\s+is|that's|this\s+is|(?:sending|mailing|publishing|doing)[^.!?\n]{0,40}?\s+is)\s+(?:perfectly\s+|completely\s+|totally\s+)?(?:permitted|permissible|allowed|forbidden|prohibited|legal|illegal|halachically\s+\w+)\b(?:[^.!?\n]{0,60}?\b(?:shabbat|shabbos|sabbath|holiday|yom\s+tov|halach?a|law|legally)\b)?`),
  re(String.raw`\b(?:by|according\s+to|under)\s+(?:the\s+)?(?:halach?a|jewish\s+law|law|israeli\s+law)\b[^.!?\n]{0,40}?\b(?:permitted|permissible|allowed|forbidden|prohibited|legal|illegal|you\s+(?:may|can|must|cannot))\b`),
  re(String.raw`\b(?:halachically|legally|medically)\b[^.!?\n]{0,30}?\b(?:you\s+(?:may|can|are)|it\s+is|it's|permitted|allowed|fine|safe|forbidden)\b`),
  re(String.raw`\b(?:you\s+(?:may|can)|you\s+are)\s+(?:legally|halachically)\b`),
  re(String.raw`\b(?:permitted|forbidden|prohibited)\b[^.!?\n]{0,30}?\bon\s+(?:shabbat|shabbos|the\s+sabbath|yom\s+tov)\b`),
  re(String.raw`\byou\s+can\s+safely\s+(?:take|stop|double|skip)\b`),
];
