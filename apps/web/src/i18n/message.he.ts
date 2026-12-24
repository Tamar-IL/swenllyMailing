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
