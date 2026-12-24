/**
 * apps/api/src/domain/design/gallery.ts — the starter designs. Each is ordinary design input in the owner's
 * language, with sample words meant to be replaced, and goes through the same `parseDesign` as anything else.
 * `test/unit/design-gallery.test.ts` renders and lints every one: a starter that the send gate would refuse
 * cannot ship. Shabbat-and-festival wording is left to the owner; nothing here states a halachic fact.
 */
import { parseDesign, type EmailDesign } from './model.ts';

export type GalleryCategory = 'sale' | 'news' | 'event' | 'community' | 'service';
export type GalleryItem = { key: string; name: string; category: GalleryCategory; subject: string; design: EmailDesign;
  /** Blocks with an empty place for the owner's picture: drawn as a place in the gallery, simply absent in a message. */
  spots: readonly string[] };

const make = (key: string, name: string, category: GalleryCategory, subject: string, input: Record<string, unknown>): GalleryItem => {
  const r = parseDesign({ version: 1, masthead: true, font: 'modern', ...input });
  if (!r.ok) throw new Error(`gallery ${key}: ${r.error.path} ${r.error.code}`);
  const spots = r.design.blocks.filter((_b, i) => (input['blocks'] as { spot?: boolean }[])[i]?.spot === true).map((b) => b.id);
  return { key, name, category, subject, design: r.design, spots };
};

export const GALLERY: readonly GalleryItem[] = [
  make('show', 'ערב מיוחד', 'event', 'הזמנה לערב מיוחד', { palette: 'gold', font: 'classic', preheader: 'כל הפרטים בפנים', blocks: [
    { type: 'hero', look: 'dark', spot: true, kicker: 'ערב אחד בלבד', title: 'שם האירוע', subtitle: 'משפט אחד שאומר מה מחכה לכם' },
    { type: 'text', text: 'שלום {שם|לכם},\nאנחנו שמחים להזמין אתכם לערב שהכנו זמן רב. הנה כל מה שצריך לדעת:' },
    { type: 'event', title: 'מתי ואיפה', date: 'יום ותאריך', time: '20:00', place: 'כתובת מלאה', note: 'הדלתות נפתחות חצי שעה לפני' },
    { type: 'pictureText', spot: true, side: 'start', title: 'מה מחכה לכם', text: 'כמה מילים על האירוע: מי מופיע, מה מיוחד בו, ולמי הוא מתאים.' },
    { type: 'button', label: 'להזמנת מקומות', action: 'reply', replySubject: 'הזמנת מקומות לערב', style: 'solid' },
  ] }),
  make('collection', 'קולקציה חדשה', 'sale', 'הקולקציה החדשה הגיעה', { palette: 'plum', preheader: 'הצצה ראשונה למה שהגיע', blocks: [
    { type: 'hero', spot: true, kicker: 'חדש בחנות', title: 'הקולקציה החדשה כאן', subtitle: 'הצצה ראשונה, לפני כולם' },
    { type: 'text', text: 'שלום {שם|לכם},\nפתחנו את הארגזים. הנה הפריטים שאהבנו במיוחד:' },
    { type: 'product', spot: true, title: 'שם המוצר הראשון', description: 'משפט קצר שמסביר למה כדאי.', price: '149 ₪', oldPrice: '', note: '' },
    { type: 'product', spot: true, title: 'שם המוצר השני', description: 'משפט קצר שמסביר למה כדאי.', price: '189 ₪', oldPrice: '219 ₪', note: 'עד גמר המלאי' },
    { type: 'button', label: 'לשאלות ולהזמנות', action: 'reply', replySubject: 'הקולקציה החדשה', style: 'solid' },
  ] }),
  make('story', 'סיפור עם תמונות', 'community', 'סיפור קטן מאצלנו', { palette: 'forest', font: 'classic', preheader: 'שתי דקות של קריאה', blocks: [
    { type: 'heading', text: 'סיפור קטן מאצלנו', level: 1, align: 'center' },
    { type: 'pictureText', spot: true, side: 'start', title: 'איך זה התחיל', text: 'כתבו כאן את תחילת הסיפור. שתיים או שלוש שורות מספיקות.' },
    { type: 'pictureText', spot: true, side: 'end', title: 'מה קורה היום', text: 'כתבו כאן את ההמשך, ומה תרצו שהקוראים יזכרו.' },
    { type: 'quote', text: 'כאן אפשר לצטט מילים טובות שקיבלתם.', author: 'שם הכותב' },
    { type: 'button', label: 'כתבו לנו', action: 'reply', replySubject: 'הסיפור שלכם', style: 'outline' },
  ] }),
  make('sale-week', 'מבצע השבוע', 'sale', 'מבצע השבוע מחכה לכם', { palette: 'wine', preheader: 'מחירים מיוחדים עד סוף השבוע', blocks: [
    { type: 'hero', kicker: 'רק השבוע', title: 'מבצע השבוע', subtitle: 'מחירים מיוחדים על מוצרים נבחרים' },
    { type: 'text', text: 'שלום {שם|לכם},\nבחרנו השבוע כמה מוצרים במחיר טוב במיוחד. המלאי מוגבל.' },
    { type: 'product', title: 'שם המוצר הראשון', description: 'משפט קצר שמסביר למה כדאי.', price: '49 ₪', oldPrice: '69 ₪', note: '' },
    { type: 'product', title: 'שם המוצר השני', description: 'משפט קצר שמסביר למה כדאי.', price: '99 ₪', oldPrice: '', note: 'עד גמר המלאי' },
    { type: 'button', label: 'להזמנה במייל', action: 'reply', replySubject: 'הזמנה ממבצע השבוע', style: 'solid' },
    { type: 'callout', title: 'שעות פתיחה', text: 'ראשון עד חמישי, 9:00 עד 19:00', tone: 'neutral' },
  ] }),
  make('coupon', 'קוד הטבה', 'sale', 'הטבה מיוחדת בשבילכם', { palette: 'gold', preheader: 'קוד הטבה אישי בפנים', blocks: [
    { type: 'hero', kicker: 'תודה שאתם איתנו', title: 'הטבה בשבילכם', subtitle: '' },
    { type: 'text', text: '{שם|לקוחות יקרים}, רצינו לומר תודה.\nהציגו את הקוד בקנייה הבאה:', align: 'center' },
    { type: 'coupon', title: '10% הנחה', code: 'TODA10', note: 'בתוקף עד סוף החודש, בקנייה מעל 100 ₪' },
    { type: 'text', text: 'אפשר להשתמש בקוד פעם אחת, בחנות או בטלפון.', size: 'small', align: 'center' },
  ] }),
  make('new-product', 'מוצר חדש', 'sale', 'הגיע משהו חדש', { palette: 'teal', preheader: 'רוצים להיות הראשונים?', blocks: [
    { type: 'hero', kicker: 'חדש אצלנו', title: 'שם המוצר החדש', subtitle: 'משפט אחד שאומר מה הוא נותן' },
    { type: 'heading', text: 'למה תאהבו אותו', level: 2 },
    { type: 'list', style: 'check', items: ['יתרון ראשון, במילים פשוטות', 'יתרון שני', 'יתרון שלישי'] },
    { type: 'product', title: 'מחיר השקה', description: '', price: '129 ₪', oldPrice: '159 ₪', note: 'לשבוע הראשון בלבד' },
    { type: 'button', label: 'אני רוצה להזמין', action: 'reply', replySubject: 'הזמנת המוצר החדש', style: 'solid' },
  ] }),
  make('newsletter', 'עלון שבועי', 'news', 'העדכון השבועי שלנו', { palette: 'navy', font: 'classic', preheader: 'שלושה דברים שכדאי לדעת השבוע', blocks: [
    { type: 'hero', kicker: 'העלון השבועי', title: 'מה חדש השבוע', subtitle: '' },
    { type: 'text', text: 'שלום {שם|לכולם},\nריכזנו עבורכם את עיקרי הדברים מהשבוע האחרון.' },
    { type: 'heading', text: 'הנושא הראשון', level: 2 },
    { type: 'text', text: 'שתיים או שלוש שורות על הנושא. כתבו כמו שאתם מדברים.' },
    { type: 'divider' },
    { type: 'heading', text: 'הנושא השני', level: 2 },
    { type: 'text', text: 'שתיים או שלוש שורות על הנושא.' },
    { type: 'divider' },
    { type: 'columns', columns: [{ title: 'בקצרה', text: 'עדכון קצר אחד.' }, { title: 'לתשומת לבכם', text: 'עדכון קצר נוסף.' }] },
    { type: 'button', label: 'יש לי שאלה', action: 'reply', replySubject: 'שאלה על העלון', style: 'outline' },
  ] }),
  make('announcement', 'הודעה חשובה', 'news', 'הודעה חשובה', { palette: 'slate', preheader: '', blocks: [
    { type: 'heading', text: 'הודעה חשובה', level: 1 },
    { type: 'text', text: 'שלום {שם|לכולם},' },
    { type: 'callout', title: 'מה משתנה', text: 'כתבו כאן את השינוי במשפט אחד ברור, כולל התאריך.', tone: 'warning' },
    { type: 'text', text: 'כאן אפשר להוסיף את הרקע, ומה צריך לעשות אם זה נוגע לכם.' },
    { type: 'button', label: 'לשאלות', action: 'reply', replySubject: 'שאלה על ההודעה', style: 'outline' },
  ] }),
  make('hours', 'שינוי שעות פתיחה', 'service', 'שעות הפתיחה החדשות', { palette: 'forest', preheader: 'שימו לב לשעות החדשות', blocks: [
    { type: 'hero', kicker: '', title: 'שעות הפתיחה מתעדכנות', subtitle: 'החל מיום ראשון הקרוב' },
    { type: 'columns', columns: [{ title: 'ראשון עד חמישי', text: '9:00 עד 19:00' }, { title: 'יום שישי וערבי חג', text: '9:00 עד 12:00' }] },
    { type: 'text', text: 'נשמח לראות אתכם.', align: 'center' },
  ] }),
  make('invitation', 'הזמנה לאירוע', 'event', 'אתם מוזמנים', { palette: 'plum', font: 'classic', preheader: 'שמרו את התאריך', blocks: [
    { type: 'hero', kicker: 'בשמחה רבה', title: 'אתם מוזמנים', subtitle: 'נשמח לראותכם איתנו' },
    { type: 'event', title: 'שם האירוע', date: 'יום ותאריך', time: 'שעה', place: 'כתובת מלאה', note: 'הכניסה חופשית' },
    { type: 'text', text: 'כמה מילים על האירוע: מה יהיה בו, ולמי הוא מתאים.' },
    { type: 'button', label: 'אישור הגעה במייל', action: 'reply', replySubject: 'אישור הגעה', style: 'solid' },
  ] }),
  make('shiur', 'הודעה על שיעור', 'event', 'השיעור השבועי', { palette: 'navy', font: 'classic', preheader: '', blocks: [
    { type: 'hero', kicker: 'לכבוד הציבור', title: 'השיעור השבועי', subtitle: '' },
    { type: 'event', title: 'נושא השיעור', date: 'יום בשבוע', time: 'שעה', place: 'מקום השיעור', note: '' },
    { type: 'text', text: 'השיעור פתוח לכולם. נשמח לראותכם.', align: 'center' },
  ] }),
  make('community', 'עדכון קהילה', 'community', 'עדכון לקהילה', { palette: 'royal', preheader: 'מה קורה אצלנו', blocks: [
    { type: 'hero', kicker: '', title: 'עדכון לקהילה', subtitle: '' },
    { type: 'text', text: 'שלום {שם|לכולם},\nאלו הדברים שעל הפרק:' },
    { type: 'list', style: 'bullet', items: ['עדכון ראשון', 'עדכון שני', 'עדכון שלישי'] },
    { type: 'callout', title: 'צריכים עזרה', text: 'מחפשים מתנדבים. מי שיכול, שישיב להודעה.', tone: 'accent' },
  ] }),
  make('thanks', 'מכתב תודה', 'community', 'תודה לכם', { palette: 'gold', font: 'classic', preheader: '', blocks: [
    { type: 'heading', text: 'תודה', level: 1, align: 'center' },
    { type: 'text', text: 'שלום {שם|לכם},\n\nרצינו לעצור לרגע ולומר תודה. בלעדיכם זה לא היה קורה.', size: 'large' },
    { type: 'quote', text: 'כאן אפשר לצטט מילים טובות שקיבלתם.', author: 'שם הכותב' },
    { type: 'text', text: 'בהערכה רבה' },
  ] }),
  make('feedback', 'בקשת חוות דעת', 'service', 'נשמח לשמוע מכם', { palette: 'teal', preheader: 'שאלה אחת, תשובה קצרה', blocks: [
    { type: 'hero', kicker: '', title: 'איך היה?', subtitle: 'שאלה אחת, תשובה קצרה' },
    { type: 'text', text: 'שלום {שם|לכם},\nנשמח לדעת מה היה טוב ומה כדאי לשפר. אנחנו קוראים כל תשובה.' },
    { type: 'button', label: 'כתבו לנו', action: 'reply', replySubject: 'חוות דעת', style: 'solid' },
  ] }),
  make('welcome', 'ברוכים הבאים', 'service', 'ברוכים הבאים', { palette: 'forest', preheader: 'טוב שהצטרפתם', blocks: [
    { type: 'hero', kicker: '', title: 'ברוכים הבאים', subtitle: 'טוב שהצטרפתם' },
    { type: 'text', text: 'שלום {שם|וברכה},\nתודה שהצטרפתם לרשימה שלנו. הנה מה שתקבלו:' },
    { type: 'list', style: 'check', items: ['עדכון אחד בשבוע, קצר', 'הטבות לחברי הרשימה', 'תשובה אישית לכל שאלה'] },
    { type: 'button', label: 'לשאלות', action: 'reply', replySubject: 'שאלה', style: 'outline' },
  ] }),
];

/**
 * Sample words that are never a real message: an owner who picked a starter and forgot one would mail `שם המוצר הראשון` to
 * everybody. Only phrases nobody would write on purpose; the rest of a starter reads well as it stands.
 */
const SAMPLE = /שם המוצר (?:החדש|הראשון|השני)|משפט (?:קצר|אחד) ש(?:מסביר|אומר)[^\n]*|(?<=^▪ )הנושא (?:הראשון|השני)(?=\s*$)|שתיים או שלוש שורות[^\n]*|כתבו כאן את[^\n]*|כאן אפשר (?:להוסיף|לצטט)[^\n]*|יתרון (?:ראשון|שני|שלישי)|(?<=^• )עדכון (?:ראשון|שני|שלישי)(?=\s*$)|^עדכון קצר (?:אחד|נוסף)\.?$|שם (?:האירוע|הכותב)(?=\s*$)|יום ותאריך|יום בשבוע(?=\s*$)|(?<=: )כתובת מלאה|(?<=: )מקום השיעור|(?<=▪ )נושא השיעור|כמה מילים על האירוע[^\n]*/gmu;
export const sampleWordsIn = (text: string): string[] => [...new Set([...text.matchAll(SAMPLE)].map((m) => m[0].trim()))];

export const galleryItem = (key: string): GalleryItem | null => GALLERY.find((g) => g.key === key) ?? null;
