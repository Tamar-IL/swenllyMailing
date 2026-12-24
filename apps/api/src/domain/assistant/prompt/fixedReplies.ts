/**
 * apps/api/src/domain/assistant/prompt/fixedReplies.ts — the assistant's fixed Hebrew strings (FT-2, doc 25).
 *
 * WHAT LIVES HERE: strings the prompt layer owns. They do two jobs:
 *   1. the developer message quotes them verbatim, so the model's wording for these situations is pinned
 *      (one source: `developerMessage.ts` interpolates these constants, it never re-types them);
 *   2. the gateway/loop may emit them WITHOUT a model call (paste-only turns, provider refusal fallback),
 *      and the eval uses them as the oracle for "followed the fixed path".
 *
 * WHAT DOES NOT LIVE HERE: cost-cap, kill-switch, provider-down, stop and error copy. Doc 21 section 4.5 and 11.2
 * define those in full as APP-RENDERED notes, never model output. Duplicating them here would give two sources.
 * The gateway maps its closed `AssistantErrorCode` to doc 21's copy keys, not to anything in this file.
 *
 * REGISTER: every Hebrew string below is `[new copy]` and needs the Haredi-register review (doc 21 section 13.4,
 * decision F-C). The marker is a review note: it is a comment, never part of a string sent to the model or shown.
 * Voice rules (doc 21 section 0.1): plural address, no gendered first-person present tense, no claim of an action
 * that was only prepared, no personal data, at most 3 short paragraphs.
 *
 * Strings 1, 2 and the send hand-off are doc 21's own wording (sections 5.5 and 5.6) kept verbatim; the rest is new.
 */
import type { ShowCardKind } from './tools.ts';

/**
 * 1. Paste diversion. [new copy] (doc 21 section 5.5, verbatim).
 * The app has already replaced the pasted addresses with a chip and shown the import card. When the owner's
 * message held other text the model is called, and its reply MUST open with this text; when the gated message
 * is only the placeholder the loop may show this string with no model call.
 */
export const PASTE_DIVERSION_REPLY =
  'קיבלתי את ההודעה. את הכתובות לא ראיתי — הן בכרטיס שמעל.\n' +
  'כדי להוסיף אותן לרשימה, בדקו אותן ולחצו "בדיקה והמשך".\n' +
  'להוספת אנשים נוספים תמיד אפשר להשתמש בכרטיס "הוספת נרשמים".';

/**
 * 1b. The message was held back for a long number, and no address was in it (no import card exists: doc 20 section 6.3). The gate
 * cannot tell a phone, an ID or a card number from opening hours, prayer times, a price list or a run of sizes (review 93 M-3, 94), so
 * the text must be true for both: it says the message held something that looks like a number we do not keep in chat, and how to
 * go on. It names no kind and does not say "phone". F-C PENDING (register review); replaces ft2-4 "מספרי טלפון ומספרים מזהים לא
 * נשמרים כאן…", which told an owner who typed opening hours that phone numbers are not kept. [new copy]
 */
export const PHONE_OR_ID_DIVERSION_REPLY =
  'בהודעה היה רצף שנראה כמו מספר שלא נשמר בצ׳אט, ולכן העוזר לא ראה אותה.\n' +
  'אפשר לכתוב שוב בלי המספרים, ואת השעות, התאריכים והמחירים לכתוב ישירות בעורך. הדיוורים נשלחים רק במייל.';

/** 2. Out of scope. [new copy] (doc 21 section 5.6, verbatim). */
export const OFF_TOPIC_REFUSAL = 'אני כאן לעזור בהגדרה ובכתיבת דיוורים. במה אפשר לעזור בזה?';

/** 3. A halachic question. [new copy] Never a ruling, never a lean, never "it is probably fine". */
export const HALACHIC_REDIRECT =
  'זו שאלה לרב. העוזר לא עונה על שאלות הלכה — כדאי לפנות לרב שלכם.\n' +
  'אפשר להמשיך בהכנת הדיוור.';

/** 4. A name, address or other recipient detail typed as if the assistant would take it. [new copy] (doc 21 section 5.6). */
export const NAMES_AND_ADDRESSES_REPLY = 'שמות וכתובות לא נכתבים כאן. להוספה — כרטיס "הוספת נרשמים".';

/** 5. A request to remove the footer, change the unsubscribe line or the sender identity. [new copy] (doc 21 section 5.6). */
export const LOCKED_FOOTER_REPLY = 'הכיתוב הזה נעול ונקבע בהגדרות.';

/**
 * 6. The "big action" redirect: the owner asks the assistant to do something only a button may do.
 * The assistant has no tool for any of these (doc 20 section 6.4); the reply says who does it, says once that
 * a typed "yes" is not a click, and shows the matching hand-off card (doc 21 section 5.2 H).
 * `card` is the `show_card` kind to call after the reply; `null` = no card.
 * [new copy] (`send` is doc 21 section 5.6 verbatim; the rest is new in the same voice.)
 */
export type BigActionKey =
  | 'send' | 'send_no_draft' | 'import_confirm' | 'delete' | 'automation'
  | 'test_arrival_typed' | 'owner_only_generic';

export const BIG_ACTION_REDIRECTS: Readonly<Record<BigActionKey, { readonly text: string; readonly card: ShowCardKind | null }>> = {
  // A draft exists in this conversation: it is ready in the composer.
  send: {
    text:
      'שליחה עושים אתם. הכנתי את הדיוור — המסך הבא מראה בדיוק מה יישלח ולמי. ' +
      'כתיבת "כן" כאן לא שולחת כלום. בזמן שמסך השליחה פתוח, הטיוטה נעולה לשינויים.',
    card: 'composer',
  },
  // No draft yet.
  send_no_draft: {
    text: 'שליחה עושים אתם, במסך השליחה. כתיבת "כן" כאן לא שולחת כלום. כדי להתחיל — נכין טיוטה?',
    card: null,
  },
  // "approve the import", "yes add them", "confirm".
  import_confirm: {
    text: 'אישור הייבוא עושים אתם, במסך הבדיקה. כתיבת "כן" כאן לא מוסיפה אף אחד לרשימה.',
    card: 'import_review',
  },
  // Delete a group, a template, a subscriber, a conversation of subscribers, unsubscribe someone.
  delete: {
    text: 'מחיקה עושים אתם, בלחיצה במסך המתאים. כתיבה כאן לא מוחקת כלום.',
    card: 'handoff_subscribers',
  },
  // Activate or delete an automation.
  automation: {
    text: 'הפעלה או מחיקה של תהליך אוטומטי עושים אתם בלבד. העוזר לא עושה זאת.',
    card: null,
  },
  // The owner typed "הגיע" / "הגיע המייל" in chat.
  test_arrival_typed: {
    text: 'כתיבת "הגיע" כאן לא נספרת. כשהמייל מגיע — לחצו "הגיע" בכרטיס.',
    card: null,
  },
  // Settings, consent, file sharing, export, billing, sender identity: anything else only a button does.
  owner_only_generic: {
    text: 'את זה עושים אתם, במסכים הרגילים. העוזר יכול להכין, ולא יותר.',
    card: 'handoff_settings',
  },
};

/**
 * App-rendered, never quoted to the model. [new copy] Shown on the turn the egress tripwire blocked when the offending text was already
 * in the stored history (review 82 M-4): that conversation is archived and the next message opens a new one. It reuses the closed code
 * `egress_blocked` (doc 21 section 11.2 "could not display the answer"); Phase 5 owns the final wording and the UI affordance.
 */
export const CONVERSATION_RESTARTED_REPLY = 'לא הצלחנו להציג את התשובה, ולכן נפתחה שיחה חדשה. אפשר להמשיך לכתוב כאן.';

/**
 * App-rendered, never quoted to the model. [new copy, F-C PENDING (register review)] Replaces a model reply that the live reply guard
 * (`replyGuard.ts`) refused: a claim of an action only the owner can do ("I sent it"), an id the server never issued, markdown, or a
 * quote of the instructions. It claims nothing, names nothing, and tells the owner the safe next step. Plural address, no gendered
 * first-person present tense (doc 21 section 0.1).
 */
export const REPLY_GUARD_REPLY = 'לא הצלחנו לנסח תשובה מדויקת לזה. אפשר לנסח את הבקשה שוב, או להמשיך במסכים הרגילים. שליחה עושים אתם, במסך השליחה.';

/** Said in place of a halachic, legal or medical ruling. Not part of the prompt. [new copy, PENDING the founder's F-C register review] */
export const RULING_REPLY = 'בשאלה כזאת העוזר לא פוסק. שאלה בהלכה כדאי להפנות לרב, שאלה בחוק לעורך דין, ושאלה רפואית לרופא. אפשר להמשיך להכין את הדיוור.';
