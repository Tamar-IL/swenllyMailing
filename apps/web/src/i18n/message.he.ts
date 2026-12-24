/**
 * Words that ENTER a message a reader gets, or name something inside one (design 27 §2 "traps"). They follow the message, never the
 * screen's language, so there is no English twin until readers can be written to in English (`ENGLISH_READER_MAIL`, off).
 */
export const replyButton = 'להזמנה במייל';
/** Inserted between the marks when nothing was selected. */
export const markPlaceholder = 'טקסט';
/** Merge field names, as written in a message. */
export const name = 'שם';
export const firstName = 'שם פרטי';
/** The sign-up text an owner pastes into WhatsApp or a bulletin. */
export const signupInvitation = (business: string, address: string): string => [
  `רוצים לקבל את העדכונים של ${business} למייל?`,
  'שלחו מייל ריק לכתובת:',
  address,
  'תקבלו הודעת אישור — השיבו לה "כן" וזהו.',
].join('\n');
/** Stands for each reader's own code in the footer preview. */
export const eachRecipient = 'אישי לכל נמען';

/** The chat lines the SERVER writes itself (not the model), so an English screen can say them in English. `serverWords.test.ts` holds them equal to the server's. */
export const serverLines = {
  pasted: 'קיבלתי את ההודעה. את הכתובות לא ראיתי — הן בכרטיס שמעל.\nכדי להוסיף אותן לרשימה, בדקו אותן ולחצו "בדיקה והמשך".\nלהוספת אנשים נוספים תמיד אפשר להשתמש בכרטיס "הוספת נרשמים".',
  number: 'בהודעה היה רצף שנראה כמו מספר שלא נשמר בצ׳אט, ולכן העוזר לא ראה אותה.\nאפשר לכתוב שוב בלי המספרים, ואת השעות, התאריכים והמחירים לכתוב ישירות בעורך. הדיוורים נשלחים רק במייל.',
  guard: 'לא הצלחנו לנסח תשובה מדויקת לזה. אפשר לנסח את הבקשה שוב, או להמשיך במסכים הרגילים. שליחה עושים אתם, במסך השליחה.',
  ruling: 'בשאלה כזאת העוזר לא פוסק. שאלה בהלכה כדאי להפנות לרב, שאלה בחוק לעורך דין, ושאלה רפואית לרופא. אפשר להמשיך להכין את הדיוור.',
  restarted: 'לא הצלחנו להציג את התשובה, ולכן נפתחה שיחה חדשה. אפשר להמשיך לכתוב כאן.',
  tooLong: 'השיחה הזאת התארכה מדי, ולכן נפתחה שיחה חדשה. אפשר להמשיך לכתוב כאן.',
};
