/** Places to begin when the owner writes the mail alone. Every one is a complete mail in the studio's own name. */
import { brand, type Block } from '../workspace/model'

export type Template = { id: string; name: string; hint: string; blocks: () => Block[] }
const cover = (text: string, look: Partial<Block> = {}): Block => ({ type: 'cover', text, caption: brand.mark, photo: true, ...look })
const MINT = { photo: false, bg: '#cae6d8', fg: '#003e35' }, PINE = { photo: false }, SOFT = { photo: false, bg: '#edf4ee', fg: '#003e35' }
const mail = (subject: string, ...rest: Block[]): Block[] => [{ type: 'subject', text: subject }, ...rest, { type: 'footer', text: `${brand.name}　·　להסרה השיבו ״הסרה״` }]
export const TEMPLATES: Template[] = [
  { id: 'news', name: 'ניוזלטר', hint: 'כמה נושאים קצרים', blocks: () => mail('מה חדש אצלנו החודש', cover('החדשות של החודש.', MINT), { type: 'text', text: 'שלום,\n\nכמה דברים קצרים שרצינו לשתף.' }, { type: 'heading', text: 'הנושא הראשון' }, { type: 'text', text: 'כאן מספרים במשפט או שניים מה חשוב לדעת.' }, { type: 'rule', text: '' }, { type: 'heading', text: 'הנושא השני' }, { type: 'text', text: 'ועוד עדכון קצר, עם כל מה שצריך.' }) },
  { id: 'invite', name: 'הזמנה', hint: 'אירוע, סדנה או שיעור', blocks: () => mail('נשמח לראותכם', cover('מזמינים אתכם.'), { type: 'text', text: 'שלום,\n\nאנחנו שמחים להזמין אתכם.' }, { type: 'heading', text: 'מתי ואיפה' }, { type: 'text', text: 'היום, השעה והכתובת.' }, { type: 'cta', text: 'להרשמה, השיבו למייל הזה עם שם מלא.' }) },
  { id: 'notice', name: 'הודעה', hint: 'שינוי או עדכון אחד', blocks: () => mail('עדכון קצר', cover('שימו לב לשינוי.', PINE), { type: 'text', text: 'שלום,\n\nרצינו לעדכן אתכם בשינוי אחד. כאן כותבים מה השתנה וממתי.' }, { type: 'cta', text: 'לשאלות, אפשר להשיב למייל הזה.' }) },
  { id: 'offer', name: 'מבצע', hint: 'מוצר, מחיר ומועד', blocks: () => mail('לזמן מוגבל', cover('מחיר מיוחד לרשימה.', MINT), { type: 'heading', text: 'שם המוצר' }, { type: 'text', text: 'מה מקבלים, כמה זה עולה, ועד מתי.' }, { type: 'cta', text: 'להזמנה, השיבו ״מעוניינים״.' }) },
  { id: 'thanks', name: 'תודה', hint: 'אחרי אירוע או רכישה', blocks: () => mail('תודה רבה', cover('תודה מכל הלב.', SOFT), { type: 'text', text: 'שלום,\n\nתודה שהייתם איתנו. היה לנו לעונג.' }, { type: 'cta', text: 'נשמח לשמוע איך היה. אפשר פשוט להשיב.' }) },
  { id: 'letter', name: 'מכתב', hint: 'רק מילים, בלי עיצוב', blocks: () => mail('כמה מילים', { type: 'text', text: 'שלום,\n\nכאן כותבים.' }) },
]
export const blank = () => mail('', { type: 'heading', text: 'כותרת' }, { type: 'text', text: 'כאן מתחילים לכתוב.' })
