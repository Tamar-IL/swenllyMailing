/** apps/web/test/gallery.search.test.ts — what owners type to find a ready design, and that it brings the right one near the top. */
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { GALLERY, gallerySummary } from '../../api/src/domain/design/gallery.ts';
import { SEARCH_WORDS } from '../../api/src/domain/design/gallery/search.ts';
import type { GallerySummary } from '../src/lib/api.ts';
import { findDesigns } from '../src/lib/gallery.ts';
import { gallery as he } from '../src/i18n/heDesigner.ts';
import { gallery as en } from '../src/i18n/enDesigner.ts';

const items = GALLERY.map(gallerySummary) as GallerySummary[];
const find = (search: string, words: typeof he | typeof en) => findDesigns(items, search, (i) => ({
  name: `${words.itemName(i.key, i.name)} ${i.name}`, words: `${i.find} ${i.subject} ${words.itemWords(i.key)}`, topic: words.categories[i.category],
}));

/** What is typed, and a design that must be among the first six. */
const HEBREW: [string, string][] = [
  ['פסח', 'holiday-greeting'], ['לפסח', 'holiday-orders'], ['ערב פסח', 'holiday-hours'], ['קיטרינג', 'catering'], ['קייטרינג', 'catering'], ['קטרינג', 'catering'],
  ['מחירון לחג', 'holiday-orders'], ['מחירון', 'price-list'], ['מחירונים', 'price-list'], ['ראש השנה', 'holiday-greeting'], ['שנה טובה', 'holiday-greeting'],
  ['סוכות', 'holiday-orders'], ['חנוכה', 'holiday-greeting'], ['פורים', 'gift-guide'], ['משלוח מנות', 'gift-guide'], ['שבועות', 'holiday-greeting'], ['ל"ג בעומר', 'holiday-greeting'],
  ['לג בעומר', 'holiday-greeting'], ['ט״ו בשבט', 'holiday-greeting'], ['ברכה לחג', 'holiday-greeting'], ['לחג ברכה', 'holiday-greeting'], ['סגור בחג', 'holiday-closed'],
  ['נדל"ן', 'apartment'], ['נדלן', 'apartment'], ['דירה למכירה', 'apartment'], ['דירות להשכרה', 'apartment-list'], ['דרושים', 'job-post'], ['דרוש עובד', 'job-post'],
  ['הזמנה', 'invitation'], ['הזמנה לחתונה', 'invitation'], ['הזמנות', 'invitation'], ['הזמנה לערב', 'invitation'], ['מבצע', 'sale-week'], ['מבצעים', 'sale-week'],
  ['קופון', 'coupon'], ['הנחה ללקוחות', 'sale-week'], ['מוצר חדש', 'new-product'], ['חדש מוצר', 'new-product'], ['ספר חדש', 'book-release'], ['יריד ספרים', 'book-fair'],
  ['שיעור תורה', 'shiur'], ['שיעורים', 'shiur'], ['קורס', 'course-open'], ['הרשמה לקורס', 'course-open'], ['אסיפת הורים', 'parents-evening'], ['אספת הורים', 'parents-evening'],
  ['טיול שנתי', 'class-trip'], ['תרומה', 'campaign'], ['גיוס תרומות', 'campaign'], ['תודה לתורמים', 'donor-thanks'], ['קבלה', 'receipt'], ['זמני תפילה', 'weekly-board'],
  ['עלון שבועי', 'newsletter'], ['פרשת שבוע', 'column'], ['תור לרופא', 'appointment'], ['שעות פתיחה', 'hours'], ['תפריט', 'menu-week'], ['תפריט לשבת', 'menu-week'],
  ['ברוכים הבאים', 'welcome'], ['סקר', 'survey'], ['אבידה', 'lost-found'], ['השבת אבידה', 'lost-found'], ['עוגות', 'bakery-orders'], ['הצעת מחיר', 'business-offer'],
  ['מכתב אישי', 'letter-personal'], ['תבנית מייל לקייטרינג', 'catering'], ['אינסטלטור', 'tradesman'], ['קטלוג', 'catalogue-by-mail'], ['מחרון', 'price-list'],
];
const ENGLISH: [string, string][] = [
  ['Passover', 'holiday-greeting'], ['pesach', 'holiday-orders'], ['Chanukah', 'holiday-greeting'], ['Rosh Hashanah', 'holiday-greeting'], ['sukkot orders', 'holiday-orders'],
  ['holiday price list', 'holiday-orders'], ['price list', 'price-list'], ['prices', 'price-list'], ['sale', 'sale-week'], ['wedding invitation', 'invitation'], ['catering', 'catering'],
  ['new product', 'new-product'], ['job', 'job-post'], ['apartment for rent', 'apartment-list'], ['fundraising', 'campaign'], ['newsletter', 'newsletter'], ['thank you', 'thanks'],
  ['welcome email', 'welcome'], ['opening hours', 'hours'], ['course', 'course-open'], ['book launch', 'book-release'], ['menu', 'menu-week'], ['פסח', 'holiday-greeting'],
];

describe('gallery search: what an owner types', () => {
  for (const [lang, list, words] of [['Hebrew', HEBREW, he], ['English', ENGLISH, en]] as const) {
    it(`${lang}: ${list.length} searches bring the design among the first six`, () => {
      const wrong = list.flatMap(([search, key]) => {
        const r = find(search, words), first = r.items.slice(0, 6).map((i) => i.key);
        return r.how === 'all' && first.includes(key) ? [] : [`${search} -> ${r.how}: ${first.join(', ')} (wanted ${key})`];
      });
      assert.deepEqual(wrong, []);
    });
  }
  it('a topic\'s holidays do not turn into every design: a search still narrows', () => {
    for (const s of ['פסח', 'קיטרינג', 'דרושים', 'סקר', 'קופון']) assert.ok(find(s, he).items.length < items.length / 3, `${s}: ${find(s, he).items.length}`);
  });
  it('some of the words: the nearest, said as such; no word at all: the whole list, never an empty page', () => {
    const some = find('מחירון לקסדות', he);
    assert.equal(some.how, 'near'); assert.ok(some.items.slice(0, 3).some((i) => i.key === 'price-list'));
    const nothing = find('בלבלבל', he);
    assert.equal(nothing.how, 'nothing'); assert.equal(nothing.items.length, items.length);
    assert.equal(find('  ', he).items.length, items.length);
  });
  it('the hand-kept words belong to designs that exist', () => {
    assert.deepEqual(Object.keys(SEARCH_WORDS).filter((k) => !items.some((i) => i.key === k)), []);
    assert.deepEqual(items.filter((i) => !(i.key in SEARCH_WORDS)).map((i) => i.key), []);
  });
});
