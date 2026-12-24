/**
 * apps/api/src/domain/design/words.ts — the words and the reading direction the renderer adds by itself.
 *
 * One value for each, so that an English message is a second entry here and not a second renderer. A block takes `dir`,
 * `start` and `end` from the direction it is given and never writes `rtl` or `right` of its own.
 */
export type Direction = { lang: string; dir: 'rtl' | 'ltr'; start: 'right' | 'left'; end: 'right' | 'left' };
export const HEBREW: Direction = { lang: 'he', dir: 'rtl', start: 'right', end: 'left' };

export const WORDS = {
  /** A picture in the text part, and in the view of a message whose pictures were removed. */
  picture: (alt: string): string => `[תמונה: ${alt}]`,
  /** The start of that line, for the lint, which must not count a picture's description as readable text (L-02). */
  pictureLine: /^\[תמונה: .*\]$/gm,
};
/** The sentence under a reply button. It is the renderer's, not the owner's, so it does not count as content either. */
export const REPLY_LINE = /^שלחו מייל לכתובת .*$/gm;

/** What the filter check says about pictures: what, why, and what to do. */
export const PICTURE_WORDS = {
  own: 'יש בהודעה תמונות. · אצל חלק מהנמענים תוכנת הסינון תסיר אותן, ובמקומן יופיע התיאור שכתבתם. · '
    + 'בדקו בתצוגה "כשהתמונות חסומות" שההודעה ברורה גם כך.',
  logo: 'הלוגו שלכם בראש ההודעה. · אצל מי שהתמונות חסומות יופיע שם העסק במקומו. · אין צורך לעשות דבר.',
  unsupported: 'יש בהודעה תמונות. · שירות הדואר שמחובר למערכת עדיין לא יודע לשלוח תמונות בתוך ההודעה. · '
    + 'הסירו אותן כדי לשלוח עכשיו, או פנו אלינו.',
};
