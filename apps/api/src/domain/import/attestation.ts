/**
 * domain/import/attestation.ts — the owner's attestation, recorded at SAVE time (decision 4).
 *
 * The text is versioned and stored verbatim on the batch and on every consent record's request
 * leg, so a certificate shows exactly what the owner affirmed, whatever the wording is later.
 * It states the owner's own claim; it is never presented as a verified request. Final wording is
 * subject to counsel (doc 24 B1).
 */
export const ATTESTATION_VERSION = 1;

export const ATTESTATION_TEXT_HE =
  'אני מצהיר/ה שהאנשים ברשימה הזו נתנו לי את כתובת הדוא"ל שלהם כדי שאשלח להם הודעות, '
  + 'ושאני רשאי/ת לפנות אליהם. אני מבין/ה שכל אחד מהם יקבל הזמנה אחת בלבד, שלא יקבל שום הודעה נוספת '
  + 'בלי שישיב "כן", ושההצהרה הזו נשמרת כראיה.';

/** `verbal` is deliberately absent: a verbal agreement is not evidence anyone can inspect. */
export const CONSENT_BASES = ['paper_form', 'existing_customers', 'event_signup', 'other'] as const;
export type ConsentBasis = typeof CONSENT_BASES[number];

export const isConsentBasis = (v: unknown): v is ConsentBasis =>
  typeof v === 'string' && (CONSENT_BASES as readonly string[]).includes(v);

const BASIS_LABEL_HE: Record<ConsentBasis, string> = {
  paper_form: 'טופס נייר', existing_customers: 'לקוחות קיימים', event_signup: 'הרשמה באירוע', other: 'אחר',
};

/** What lands in `consent_records.request_raw_text` for an owner attestation. */
export function attestationRecordText(
  basis: ConsentBasis, note: string | null, attestedByEmail: string, batchId: string, fileSha256: string | null,
): string {
  return [
    ATTESTATION_TEXT_HE, '',
    `בסיס ההסכמה: ${BASIS_LABEL_HE[basis]}${note ? ` — ${note}` : ''}`,
    `הוצהר על ידי: ${attestedByEmail}`,
    `מזהה ייבוא: ${batchId}`,
    ...(fileSha256 ? [`sha256 של הקובץ: ${fileSha256}`] : []),
  ].join('\n');
}
