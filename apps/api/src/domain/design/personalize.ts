/**
 * apps/api/src/domain/design/personalize.ts — merge fields: `{שם}`, `{שם|חברים}`, `{שם פרטי|...}`, and the owner's own
 * fields by their name: `{עיר}`, `{עיר|אצלכם}`.
 *
 * THE VALUE IS UNTRUSTED. A subscriber's display name comes from the `From:` header they sent (or from an
 * imported list), and a field's value from the same list, so both are an outsider's text landing in the owner's voice.
 * `cleanName` and `cleanValue` strip everything that could mean something to the layers it passes through: header line
 * breaks, the inline markup, merge and lane braces, bidi overrides, and anything shaped like a link or an address. A
 * "name" that is really a URL is not a name, and is treated as absent.
 *
 * A NAME NOBODY KNOWS. `{עיר|אצלכם}` after the field was deleted still reads as its fallback: the words the owner chose
 * for "we do not know" are right for "there is no such field" too. Without a fallback it stays as typed, which the lint
 * points at (L-17) and which is what a pair of braces that was never a field needs.
 */
/** `undefined` = no field by this name; `null` = the field exists and this person has no value in it. */
export type FieldLookup = (key: string) => string | null | undefined;
export type Person = { name: string | null; fields?: FieldLookup };

/** The built-in tokens. Another language is another line here (`['name', 'full']`); both words are already reserved below. */
const NAME_TOKENS: ReadonlyMap<string, 'full' | 'first'> = new Map([['שם', 'full'], ['שם פרטי', 'first']]);
/** Names an owner's field may not take: the tokens above, and the words another language will want for them. */
export const RESERVED_FIELD_NAMES: ReadonlySet<string> = new Set([
  ...NAME_TOKENS.keys(), 'שם מלא', 'שם משפחה', 'אימייל', 'מייל', 'כתובת מייל', 'סטטוס', 'קבוצה', 'קבוצות',
  'name', 'first name', 'full name', 'last name', 'email', 'e-mail', 'status', 'group', 'groups',
]);

/** One spelling per field: case, repeated spaces and invisible marks do not make a different name. */
export const fieldKey = (name: string): string =>
  name.normalize('NFC').replace(/\p{Cf}/gu, '').replace(/\s+/g, ' ').trim().toLowerCase();
export const FIELD_NAME_MAX = 30;
/** Letters of any language, digits, spaces and a few joining marks. No dot or slash: a name must never read as a link. */
const FIELD_NAME = /^(?=.*\p{L})[\p{L}\p{M}\p{N}][\p{L}\p{M}\p{N} '\-\u05F3\u05F4\u05BE]*$/u;
export const isFieldName = (name: string): boolean => [...name].length <= FIELD_NAME_MAX && FIELD_NAME.test(name);

const TOKEN = /( ?)\{([^{}|\n]{1,60})(?:\|([^{}\n]{0,60}))?\}/g;
const tokens = (): RegExp => new RegExp(TOKEN.source, 'g');
type Token = { text: string; index: number; space: string; key: string; kind: 'full' | 'first' | 'field'; fallback: string | null };
/** `null` when the braces are not a field at all: a file placeholder, a style rule, a smiley. */
function readToken(m: RegExpMatchArray | readonly string[], whole: string, index: number): Token | null {
  const key = fieldKey(m[2]!);
  const builtIn = NAME_TOKENS.get(key);
  if (!builtIn && (!isFieldName(key) || whole[index + m[1]!.length - 1] === '{')) return null;
  return { text: m[0]!.trim(), index, space: m[1]!, key, kind: builtIn ?? 'field', fallback: m[3] === undefined ? null : m[3] };
}
function tokensIn(text: string): Token[] {
  return [...text.matchAll(tokens())].flatMap((m) => { const t = readToken(m, text, m.index!); return t ? [t] : []; });
}

const INVISIBLE = /[\u0000-\u001F\u007F-\u009F\u200B-\u200F\u2028\u2029\u202A-\u202E\u2060-\u206F\uFEFF]/g;
const plainWords = (raw: string): string => raw.normalize('NFC').replace(INVISIBLE, ' ').replace(/[{}<>*_^=|[\]\\`"]/g, '').replace(/\s+/g, ' ').trim();

/** What a mail program, or a reader, may take for a full stop. Not the middle dot: it is a letter of names (`Gal·la`). */
const DOTS = /[\u2024\u2027\u2219\u22C5\u3002\uFF0E\uFF61\uFE52\u06D4\u0701\u0702\uA4F8]/g;
/** The text as a mail program would resolve it: one spelling per character, every dot a dot, nothing hidden. An ellipsis is not a dot. */
const asResolved = (s: string): string => s.replace(/[\u2025\u2026]/g, ' ').normalize('NFKC').replace(DOTS, '.')
  .replace(/[\p{Cf}\p{Default_Ignorable_Code_Point}]/gu, '');
/** Top-level domains that exist in other scripts. One missing here is still caught when a word of four letters or more stands before it. */
const ENDINGS: ReadonlySet<string> = new Set((
  'ישראל קום рф рус москва дети онлайн сайт орг ком бел укр мкд срб бг қаз мон католик ею ευ ελ հայ გე '
  + '中国 中國 香港 台湾 台灣 新加坡 澳門 澳门 公司 网络 網絡 网址 网店 网站 在线 中文网 集团 我爱你 商城 商店 商标 移动 手机 游戏 娱乐 信息 机构 政务 公益 慈善 '
  + 'みんな コム ストア セール クラウド ポイント グーグル ファッション 한국 닷컴 닷넷 삼성 '
  + 'امارات السعودية مصر قطر ایران ايران الاردن المغرب تونس فلسطين سورية سوريا عمان الجزائر العراق البحرين موريتانيا بھارت پاکستان پاكستان شبكة موقع كوم بازار بيتك همراه عرب '
  + 'भारत भारतम् भारोत कॉम नेट संगठन இந்தியா இலங்கை சிங்கப்பூர் ভারত বাংলা ভাৰত భారత్ ಭಾರತ ഭാരതം ભારત ਭਾਰਤ ଭାରତ ไทย คอม ලංකා ລາວ'
).split(' ').map((x) => x.normalize('NFKC')));

/**
 * An address in letters that are not Latin. A full stop inside a word is ordinary there too: initials (`י.כהן`, `И.Иванов`),
 * abbreviations (`בע.מ`, `רח.הרצל`), a number (`קומה 3.דירה 4`), so only an ending that exists, or a whole word before the dot, counts.
 * `י.ישראל` stays a name: Israel is a common surname, and it is an initial that stands before it.
 */
function foreignAddress(s: string): boolean {
  for (const word of s.toLowerCase().split(/[^\p{L}\p{M}\p{N}.\-'\u05F3\u05F4]+/u)) {
    const labels = word.replace(/\.+$/, '').split('.');
    const ending = labels.pop()!, before = labels.slice(labels.lastIndexOf('') + 1);
    if (before.length === 0 || !/\p{L}[\p{L}\p{M}]/u.test(ending)) continue;
    if (ENDINGS.has(ending)) { if (ending === 'ישראל' && before.every((l) => /^[א-ת]$/.test(l))) continue; return true; }
    if (before.some((l) => /\p{L}/u.test(l) && [...l].length >= 4)) return true;
  }
  return false;
}
const linkish = (raw: string): boolean => {
  const s = asResolved(raw);
  return /@|https?:|www\.|\/\//i.test(s) || /\.[a-z]{2,}\b/i.test(s) || foreignAddress(s);
};

export function cleanName(raw: string | null | undefined): string | null {
  if (!raw) return null;
  const s = plainWords(raw);
  if (s === '' || linkish(raw) || linkish(s) || !/\p{L}/u.test(s) || /\d{4,}/.test(s)) return null;
  const cut = [...s].slice(0, 40).join('').trim();
  return cut === '' ? null : cut;
}

/** A field's value as it may appear in a message. Numbers are fine here (a house number, a date); links and addresses are not. */
export function cleanValue(raw: string | null | undefined): string | null {
  if (!raw) return null;
  const s = plainWords(raw);
  if (s === '' || linkish(raw) || linkish(s) || !/[\p{L}\p{N}]/u.test(s)) return null;
  return [...s].slice(0, 100).join('').trim();
}

/** Replace every merge field. A missing value uses the owner's fallback, and with no fallback leaves no gap. */
export function personalise(text: string, person: Person | null): string {
  if (person === null || !text.includes('{')) return text;   // null = the stored, not-yet-addressed form
  const name = cleanName(person.name);
  return text.replace(tokens(), (...m) => {
    const t = readToken(m as string[], text, m[4] as number);
    if (!t) return m[0] as string;
    let value: string | null;
    if (t.kind === 'field') {
      const known = person.fields?.(t.key);
      if (known === undefined && t.fallback === null) return m[0] as string;
      value = cleanValue(known);
    } else value = name === null ? null : t.kind === 'first' ? name.split(' ')[0]! : name;
    const shown = value ?? (t.fallback ?? '').trim();
    return shown === '' ? '' : `${t.space}${shown}`;   // an empty field takes its leading space with it
  });
}

/** Reads the text as someone we know nothing about: every field, known to us or not, is empty. For checks, never for a send. */
export const NOBODY: Person = { name: null, fields: () => null };

const bare = (t: Token): boolean => (t.fallback ?? '').trim() === '';
export const hasMergeField = (text: string): boolean => tokensIn(text).length > 0;
/** Fields with no fallback: they read badly for everyone whose name, or value, we do not have. `known` = the owner's fields. */
export const fieldsWithoutFallback = (text: string, known: ReadonlySet<string> = new Set()): string[] =>
  tokensIn(text).filter((t) => bare(t) && (t.kind !== 'field' || known.has(t.key))).map((t) => t.text);
/** Braces that look like a field, and no field has that name: a deleted one, or a slip of the keyboard. */
export const unknownFields = (text: string, known: ReadonlySet<string>): string[] =>
  tokensIn(text).filter((t) => t.kind === 'field' && !known.has(t.key)).map((t) => t.text);
/** The keys of the owner's own fields a text names. */
export const fieldKeysIn = (text: string): string[] => [...new Set(tokensIn(text).filter((t) => t.kind === 'field').map((t) => t.key))];
