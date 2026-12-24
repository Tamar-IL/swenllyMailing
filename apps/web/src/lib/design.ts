/**
 * apps/web/src/lib/design.ts — the designer's pure half: block operations, undo history, the inline marks,
 * what a block still needs, what is sent to the server, and Jerusalem wall time. No React, no DOM.
 *
 * The server owns the rules (`apps/api/src/domain/design/model.ts`). What is mirrored here is only what
 * lets the owner hear about a problem beside the field, before a save refuses it.
 */
import * as message from '../i18n/message.he.ts';
import { currentLang } from '../i18n/lang.ts';
import { zoned } from './zone.ts';
import type { BlockAudience, BlockType, Brand, DesignBlock, EmailDesign, Unfinished } from './api.ts';
import { pictureOf } from './pictures.ts';

export const LIMITS = { blocks: 60, items: 30, text: 5000, short: 200, label: 60, url: 2000, columns: 3, steps: 12, stats: 4 } as const;

export const emptyDesign = (brand?: Brand | null): EmailDesign => {
  const plain: EmailDesign = { version: 1, palette: 'navy', accent: null, font: 'modern', masthead: true, preheader: '', blocks: [] };
  return brand ? withBrand(plain, brand) : plain;
};
/** The owner's own look, copied in: a later change of the brand does not reach a message that has it. */
export function withBrand(d: EmailDesign, b: Brand): EmailDesign {
  const { logo: _own, ...rest } = d;
  return { ...rest, palette: b.palette, accent: b.accent, font: b.font, masthead: b.masthead, ...(b.logo ? { logo: b.logo } : {}) };
}
export const wearsBrand = (d: EmailDesign, b: Brand): boolean =>
  d.palette === b.palette && d.accent === b.accent && d.font === b.font && d.masthead === b.masthead && d.logo?.pictureId === b.logo?.pictureId;

export const newId = (): string => `b-${Math.random().toString(36).slice(2, 10)}`;

export type FileFacts = { fileId: string; name: string; sizeText: string; requestAddress: string };

export type RowsBlock = Extract<DesignBlock, { rows: unknown }>;
/** The fields of one row, in the order they are filled in, and how many rows there may be. A row with nothing in it is not there. */
export const ROWS = {
  prices: { max: LIMITS.items, fields: [['name', LIMITS.short, true], ['price', 40, false], ['note', LIMITS.short, false]] },
  details: { max: LIMITS.items, fields: [['label', 80, false], ['value', 300, true]] },
  steps: { max: LIMITS.steps, fields: [['title', LIMITS.short, true], ['text', 1000, false]] },
  stats: { max: LIMITS.stats, fields: [['value', 40, true], ['label', 80, true]] },
} as const satisfies Record<RowsBlock['type'], { max: number; fields: readonly (readonly [string, number, boolean])[] }>;
export const emptyRow = <T extends RowsBlock['type']>(type: T): Extract<DesignBlock, { type: T; rows: unknown }>['rows'][number] =>
  Object.fromEntries(ROWS[type].fields.map(([k]) => [k, ''])) as never;
const rowsOf = (b: RowsBlock): Record<string, string>[] => b.rows;
export const hasRows = (b: DesignBlock): b is RowsBlock => 'rows' in b;
export const rowSays = (r: Record<string, string>): boolean => Object.values(r).some((v) => v.trim() !== '');

export function newBlock(type: BlockType, file?: FileFacts): DesignBlock {
  const base = { id: newId(), showTo: null as BlockAudience };
  switch (type) {
    case 'hero': return { ...base, type, kicker: '', title: '', subtitle: '' };
    case 'heading': return { ...base, type, text: '', level: 2, align: 'start' };
    case 'text': return { ...base, type, text: '', align: 'start', size: 'normal' };
    case 'list': return { ...base, type, style: 'bullet', items: [''] };
    case 'button': return { ...base, type, label: message.replyButton, action: 'reply', url: '', replySubject: '', style: 'solid' };
    case 'callout': return { ...base, type, title: '', text: '', tone: 'accent' };
    case 'product': return { ...base, type, title: '', description: '', price: '', oldPrice: '', note: '' };
    case 'coupon': return { ...base, type, title: '', code: '', note: '' };
    case 'event': return { ...base, type, title: '', date: '', time: '', place: '', note: '' };
    case 'columns': return { ...base, type, columns: [{ title: '', text: '' }, { title: '', text: '' }] };
    case 'quote': return { ...base, type, text: '', author: '' };
    case 'prices': return { ...base, type, title: '', rows: Array.from({ length: 3 }, () => emptyRow('prices')) };
    case 'details': return { ...base, type, title: '', rows: Array.from({ length: 3 }, () => emptyRow('details')) };
    case 'steps': return { ...base, type, title: '', rows: Array.from({ length: 3 }, () => emptyRow('steps')) };
    case 'stats': return { ...base, type, rows: Array.from({ length: 3 }, () => emptyRow('stats')) };
    case 'divider': return { ...base, type };
    case 'spacer': return { ...base, type, size: 'medium' };
    case 'picture': return { ...base, type, size: 'full', caption: '', url: '' };
    case 'pictureText': return { ...base, type, side: 'start', title: '', text: '', url: '' };
    case 'file': return { ...base, type, ...(file ?? { fileId: '', name: '', sizeText: '', requestAddress: '' }) };
  }
}

// ---- block operations (all return a new design; the input is never mutated) ------------------------

export function addBlock(d: EmailDesign, block: DesignBlock, at = d.blocks.length): EmailDesign {
  if (d.blocks.length >= LIMITS.blocks) return d;
  const blocks = [...d.blocks];
  blocks.splice(Math.max(0, Math.min(at, blocks.length)), 0, block);
  return { ...d, blocks };
}
/** `to` is the index the block has AFTER the move. */
export function moveBlock(d: EmailDesign, id: string, to: number): EmailDesign {
  const from = d.blocks.findIndex((b) => b.id === id);
  const target = Math.max(0, Math.min(to, d.blocks.length - 1));
  if (from < 0 || from === target) return d;
  const blocks = [...d.blocks];
  const [b] = blocks.splice(from, 1);
  blocks.splice(target, 0, b!);
  return { ...d, blocks };
}
export function duplicateBlock(d: EmailDesign, id: string, copyId = newId()): EmailDesign {
  const at = d.blocks.findIndex((b) => b.id === id);
  if (at < 0) return d;
  return addBlock(d, { ...structuredClone(d.blocks[at]!), id: copyId }, at + 1);
}
export const removeBlock = (d: EmailDesign, id: string): EmailDesign => ({ ...d, blocks: d.blocks.filter((b) => b.id !== id) });
export const updateBlock = (d: EmailDesign, next: DesignBlock): EmailDesign => ({ ...d, blocks: d.blocks.map((b) => (b.id === next.id ? next : b)) });

// ---- undo / redo ------------------------------------------------------------------------------------

export type History = {
  past: (EmailDesign | null)[]; present: EmailDesign | null; future: (EmailDesign | null)[];
  key: string | null; at: number;
};
export const startHistory = (present: EmailDesign | null = null): History => ({ past: [], present, future: [], key: null, at: 0 });
const HISTORY_MAX = 80;
/** Typing in one field is one undo step until it pauses for this long. */
const COALESCE_MS = 1200;

export function pushHistory(h: History, next: EmailDesign | null, key: string | null, now: number): History {
  if (next === h.present) return h;
  if (key !== null && key === h.key && now - h.at < COALESCE_MS && h.past.length > 0) return { ...h, present: next, future: [], at: now };
  return { past: [...h.past, h.present].slice(-HISTORY_MAX), present: next, future: [], key, at: now };
}
export const undo = (h: History): History => (h.past.length === 0 ? h
  : { past: h.past.slice(0, -1), present: h.past.at(-1)!, future: [h.present, ...h.future], key: null, at: 0 });
export const redo = (h: History): History => (h.future.length === 0 ? h
  : { past: [...h.past, h.present], present: h.future[0]!, future: h.future.slice(1), key: null, at: 0 });

// ---- inline marks and the name field ------------------------------------------------------------

export type Mark = 'bold' | 'underline' | 'italic' | 'accent';
export const MARKS: Record<Mark, string> = { bold: '**', underline: '__', italic: '^^', accent: '==' };
export type Edit = { value: string; start: number; end: number };

/** Wrap the selection in the marker, or take the marker off when it is already there. */
export function toggleMark(value: string, start: number, end: number, mark: Mark, placeholder: string = message.markPlaceholder): Edit {
  const m = MARKS[mark], n = m.length;
  let s = start, e = end;
  while (s < e && /\s/.test(value[s]!)) s++;
  while (e > s && /\s/.test(value[e - 1]!)) e--;
  const picked = value.slice(s, e);
  if (picked.length >= 2 * n && picked.startsWith(m) && picked.endsWith(m)) {
    const inner = picked.slice(n, -n);
    return { value: value.slice(0, s) + inner + value.slice(e), start: s, end: s + inner.length };
  }
  if (value.slice(s - n, s) === m && value.slice(e, e + n) === m) {
    return { value: value.slice(0, s - n) + picked + value.slice(e + n), start: s - n, end: e - n };
  }
  const inner = picked === '' ? placeholder : picked;
  return { value: value.slice(0, s) + m + inner + m + value.slice(e), start: s + n, end: s + n + inner.length };
}

export const nameToken = (kind: 'full' | 'first', fallback: string): string => fieldToken(kind === 'first' ? message.firstName : message.name, fallback);
/** `{field|fallback}`: the recipient's name, or one of the owner's own fields by its name. */
export function fieldToken(field: string, fallback: string): string {
  const clean = fallback.replace(/[{}|\n]/g, '').trim().slice(0, 60);
  return clean === '' ? `{${field}}` : `{${field}|${clean}}`;
}
export function insertAt(value: string, start: number, end: number, token: string): Edit {
  const next = value.slice(0, start) + token + value.slice(end);
  return { value: next, start: start + token.length, end: start + token.length };
}

/** As the server reads them (`domain/design/personalize.ts`); another language's word for a name is another entry here. */
const NAME_KEYS: ReadonlySet<string> = new Set([message.name, message.firstName]);
export const fieldKey = (name: string): string => name.normalize('NFC').replace(/\p{Cf}/gu, '').replace(/\s+/g, ' ').trim().toLowerCase();
const TOKEN = /\{([^{}|\n]{1,60})(?:\|([^{}\n]{0,60}))?\}/g;
/** `known` = the keys of the owner's fields. Braces that name neither the reader nor a field are the owner's own text. */
const tokensIn = (text: string, known: ReadonlySet<string>): { text: string; fallback: string; isName: boolean }[] =>
  [...text.matchAll(TOKEN)].flatMap((m) => {
    const key = fieldKey(m[1]!), isName = NAME_KEYS.has(key);
    return isName || known.has(key) ? [{ text: m[0], fallback: (m[2] ?? '').trim(), isName }] : [];
  });
const NONE: ReadonlySet<string> = new Set();
/** Merge fields with no fallback word: they leave a gap for every reader whose name, or detail, is unknown (L-13). */
export const fieldsWithoutFallback = (text: string, known: ReadonlySet<string> = NONE): string[] =>
  tokensIn(text, known).filter((x) => x.fallback === '').map((x) => x.text);
/**
 * A text as its reader sees it: a sample name, and for an own field the fallback the owner chose (nothing when there is none).
 * Never for sending, only for looking. Braces that name nothing stay as typed, as they do in the mail.
 */
export function sampleText(text: string, sampleName: string, known: ReadonlySet<string> = NONE): string {
  return text.replace(new RegExp(` ?${TOKEN.source}`, 'g'), (whole, name: string, fallback: string | undefined) => {
    const key = fieldKey(name), isName = NAME_KEYS.has(key), lead = whole.startsWith(' ') ? ' ' : '';
    const shown = key === message.firstName ? sampleName.split(' ')[0]! : isName ? sampleName : (fallback ?? '').trim();
    if (!isName && !known.has(key) && fallback === undefined) return whole;
    return shown === '' ? '' : lead + shown;
  });
}
export const namesReader = (text: string): boolean => tokensIn(text, NONE).length > 0;
export const isNameToken = (token: string): boolean => tokensIn(token, NONE).length > 0;

// ---- what a block still needs, and what is sent --------------------------------------------------

export function safeUrl(raw: string): boolean {
  const s = raw.trim();
  if (/\p{Cf}/u.test(s)) return false;   // as the server: an invisible character makes one address look like another
  if (s.length > LIMITS.url || !/^https?:\/\/[^\s<>"'`\\{}|^[\]()]+$/i.test(s)) return false;
  try {
    const u = new URL(s);
    return u.username === '' && u.password === '' && u.hostname.includes('.');
  } catch { return false; }
}

export type Issue = { field: string; problem: 'required' | 'invalid' };
/** The server's rule (`design/model.ts`): invisible characters and spaces are not words. */
const says = (s: string): boolean => /[\p{L}\p{N}\p{P}\p{S}]/u.test(s.replace(/[\p{Default_Ignorable_Code_Point}\u2800]/gu, ''));
const need = (field: string, value: string): Issue[] => (says(value) ? [] : [{ field, problem: 'required' }]);

/** A block that says something. A message made only of dividers and spacers is empty. */
export const isContentBlock = (b: DesignBlock): boolean =>
  b.type !== 'divider' && b.type !== 'spacer' && blockIssues(b).length === 0;

/** The punycode form the server will store a link's host as, when it is not plain Latin or Hebrew. */
export function punycodeHost(raw: string): string | null {
  const host = /^https?:\/\/([^/?#:]+)/i.exec(raw.trim())?.[1];
  // eslint-disable-next-line no-control-regex
  if (!host || !/[^\u0000-\u007F\u05D0-\u05EA]/.test(host) || !safeUrl(raw)) return null;
  return new URL(raw.trim()).hostname;
}

const optionalUrl = (url: string): Issue[] => (url.trim() === '' || safeUrl(url) ? [] : [{ field: 'url', problem: 'invalid' }]);

export function blockIssues(b: DesignBlock): Issue[] {
  const p = pictureOf(b);
  return [...(p ? need('picture.alt', p.alt) : []), ...ownIssues(b)];
}
function ownIssues(b: DesignBlock): Issue[] {
  switch (b.type) {
    case 'picture': return [...(b.picture ? [] : [{ field: 'picture', problem: 'required' as const }]), ...optionalUrl(b.url)];
    case 'pictureText': return [...need('text', b.text), ...optionalUrl(b.url)];
    case 'hero': return need('title', b.title);
    case 'heading': return need('text', b.text);
    case 'text': return need('text', b.text);
    case 'list': return need('items', b.items.join(''));
    case 'button': return [...need('label', b.label),
      // The server refuses a link inside a label: it would lead somewhere other than the button does.
      ...(/https?:\/\//i.test(b.label) ? [{ field: 'label', problem: 'invalid' as const }] : []),
      ...(b.action === 'link' ? (b.url.trim() === '' ? need('url', b.url) : safeUrl(b.url) ? [] : [{ field: 'url', problem: 'invalid' as const }]) : [])];
    case 'callout': return need('text', b.text);
    case 'product': return need('title', b.title);
    case 'coupon': return need('code', b.code);
    case 'event': return [...need('title', b.title), ...need('date', b.date)];
    case 'columns': return b.columns.flatMap((c, i) => need(`columns.${i}.text`, c.text));
    case 'quote': return need('text', b.text);
    case 'file': return need('fileId', b.fileId);
    case 'prices': case 'details': case 'steps': case 'stats': {
      const wanted = ROWS[b.type].fields.filter(([, , required]) => required).map(([k]) => k);
      const rows = rowsOf(b);
      // Nothing at all: said at the first row, where it is filled in.
      if (!rows.some(rowSays)) return wanted.map((k) => ({ field: `rows.0.${k}`, problem: 'required' }));
      return rows.flatMap((r, i) => (rowSays(r) ? wanted.flatMap((k) => need(`rows.${i}.${k}`, r[k]!)) : []));
    }
    case 'divider': case 'spacer': return [];
  }
}

/** Whether the owner typed anything into a block: an incomplete block with words in it must not vanish silently. */
export function hasOwnWords(b: DesignBlock): boolean {
  const skip = new Set(['id', 'type', 'showTo', 'align', 'size', 'level', 'style', 'tone', 'action', 'side', 'look', 'shape', 'band']);
  const fresh = newBlock(b.type) as unknown as Record<string, unknown>;
  return Object.entries(b).some(([k, v]) => !skip.has(k) && JSON.stringify(v) !== JSON.stringify(fresh[k]));
}

export const incompleteBlocks = (d: EmailDesign): DesignBlock[] => d.blocks.filter((b) => blockIssues(b).length > 0);

/** What the server can accept now: complete blocks only. `null` when nothing is complete yet. */
export function saveable(d: EmailDesign | null): EmailDesign | null {
  if (!d) return null;
  const blocks = d.blocks.filter((b) => blockIssues(b).length === 0)
    .map((b) => (b.type === 'list' ? { ...b, items: b.items.filter((i) => i.trim() !== '') } : hasRows(b) ? { ...b, rows: rowsOf(b).filter(rowSays) } as DesignBlock : b));
  return blocks.length === 0 ? null : { ...d, blocks };
}

/**
 * How a draft is stored: `design` is what can be sent, and the blocks that are still missing something travel beside it,
 * each with its place. Nothing complete yet: the look goes with them, so the message comes back as it was left.
 */
export function splitDesign(d: EmailDesign): { design: EmailDesign | null; unfinished: Unfinished | null } {
  const design = saveable(d);
  const held = d.blocks.flatMap((block, at) => (blockIssues(block).length > 0 ? [{ at, block }] : []));
  const { blocks: _all, ...frame } = d;
  return { design, unfinished: design === null ? { frame, blocks: held } : held.length > 0 ? { blocks: held } : null };
}
/** The message as the owner left it. A stored block is laid over an empty one of its kind, so a field added since is there. */
export function joinDesign(design: EmailDesign | null, unfinished: Unfinished | null): EmailDesign | null {
  if (unfinished === null) return design;
  const blocks = [...(design?.blocks ?? [])];
  for (const { at, block } of unfinished.blocks) blocks.splice(Math.min(at, blocks.length), 0, { ...newBlock(block.type), ...block } as DesignBlock);
  return { ...(design ?? { ...emptyDesign(), ...unfinished.frame }), blocks };
}

/** A block in one line, for its collapsed row. Marks are removed. */
export function blockSummary(b: DesignBlock): string {
  const raw = (() => {
    switch (b.type) {
      case 'hero': return b.title;
      case 'picture': return b.picture?.alt || b.caption;
      case 'pictureText': return b.title || b.text;
      case 'heading': case 'text': case 'quote': return b.text;
      case 'list': return b.items.filter((i) => i.trim() !== '').join(' · ');
      case 'button': return b.label;
      case 'callout': return b.title || b.text;
      case 'product': case 'event': return b.title;
      case 'coupon': return b.code || b.title;
      case 'columns': return b.columns.map((c) => c.title || c.text).filter(Boolean).join(' · ');
      case 'prices': case 'details': case 'steps': case 'stats':
        return ('title' in b && b.title) || rowsOf(b).filter(rowSays).map((r) => (b.type === 'details' ? r['label'] || r['value'] : r[ROWS[b.type].fields[0][0]])).filter(Boolean).join(' · ');
      case 'file': return b.name;
      default: return '';
    }
  })();
  return raw.replace(/\*\*|__|\^\^|==/g, '').replace(/\s+/g, ' ').trim();
}

/** Every word of a design, for the instant lint rail and as the words kept when no draft exists yet. */
export function designText(d: EmailDesign | null): string {
  if (!d) return '';
  return d.blocks.map((b) => {
    switch (b.type) {
      case 'hero': return [b.kicker, b.title, b.subtitle];
      case 'picture': return [b.caption, b.url];
      case 'pictureText': return [b.title, b.text, b.url];
      case 'heading': case 'text': return [b.text];
      case 'list': return b.items;
      case 'button': return [b.label, b.action === 'link' ? b.url : '', b.replySubject];
      case 'callout': return [b.title, b.text];
      case 'product': return [b.title, b.description, b.price, b.oldPrice, b.note];
      case 'coupon': return [b.title, b.code, b.note];
      case 'event': return [b.title, b.date, b.time, b.place, b.note];
      case 'columns': return b.columns.flatMap((c) => [c.title, c.text]);
      case 'quote': return [b.text, b.author];
      case 'prices': case 'details': case 'steps': case 'stats': return ['title' in b ? b.title : '', ...rowsOf(b).flatMap((r) => Object.values(r))];
      default: return [];
    }
  }).map((parts) => parts.filter((s) => s.trim() !== '').join('\n')).filter(Boolean).join('\n\n');
}

export const groupsOf = (d: EmailDesign): string[] => [...new Set(d.blocks.flatMap((b) => (b.showTo ? [b.showTo.groupId] : [])))];
export const onlyConditional = (d: EmailDesign): boolean =>
  d.blocks.length > 0 && !d.blocks.some((b) => b.showTo === null && isContentBlock(b));

/** The form a template can keep: no files (chosen per send) and no group conditions. */
export function reusableDesign(d: EmailDesign): { design: EmailDesign | null; files: number; conditions: number } {
  const kept = d.blocks.filter((b) => b.type !== 'file');
  const blocks = kept.map((b) => ({ ...b, showTo: null }));
  return {
    design: blocks.some(isContentBlock) ? saveable({ ...d, blocks }) : null,
    files: d.blocks.length - kept.length,
    conditions: kept.filter((b) => b.showTo !== null).length,
  };
}

/** `blocks.3.text` from a `design_invalid` refusal, against the ids that were actually sent. */
export function parseDesignPath(path: string, sentIds: readonly string[]): { blockId: string | null; field: string } {
  const m = /^blocks\.(\d+)(?:\.(.+))?$/.exec(path);
  if (!m) return { blockId: null, field: path };
  return { blockId: sentIds[Number(m[1])] ?? null, field: m[2] ?? '' };
}

// ---- the wall clock of the business ---------------------------------------------------------------

const parts = zoned('en-US', { hourCycle: 'h23', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit' });
/** The wall clock of the business at an instant, as `YYYY-MM-DD` and `HH:MM`, whatever zone the browser is in. */
export function wallClock(at: number | Date): { date: string; time: string } {
  const p = Object.fromEntries(parts().formatToParts(at).map((x) => [x.type, x.value])) as Record<string, string>;
  return { date: `${p['year']}-${p['month']}-${p['day']}`, time: `${p['hour']}:${p['minute']}` };
}
/**
 * `date` + `time` as read off that clock, as an ISO instant. The hour that happens twice (autumn) means the first of the two;
 * an hour that does not exist (spring) means the same moment one hour later.
 */
export function wallToIso(date: string, time: string): string | null {
  const d = /^(\d{4})-(\d{2})-(\d{2})$/.exec(date), t = /^(\d{2}):(\d{2})/.exec(time);
  if (!d || !t) return null;
  const asUtc = Date.UTC(Number(d[1]), Number(d[2]) - 1, Number(d[3]), Number(t[1]), Number(t[2]));
  if (Number.isNaN(asUtc) || Number(d[2]) > 12 || Number(t[1]) > 23 || Number(t[2]) > 59) return null;
  const wanted = `${d[0]} ${t[1]}:${t[2]}`;
  // What the clock is ahead of UTC by, a day before and a day after: the two differ only around a change of clock.
  const ahead = (at: number): number => { const w = wallClock(at); return Date.parse(`${w.date}T${w.time}:00Z`) - at; };
  const offsets = [ahead(asUtc - 86_400_000), ahead(asUtc + 86_400_000)].sort((x, y) => y - x);
  for (const offset of offsets) {
    const w = wallClock(asUtc - offset);
    if (`${w.date} ${w.time}` === wanted) return new Date(asUtc - offset).toISOString();
  }
  return new Date(asUtc - offsets[1]!).toISOString();
}

const wall = (locale: string) => zoned(locale, { weekday: 'long', day: 'numeric', month: 'long', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' });
const WALL = { he: wall('he-IL'), en: wall('en-US') };
export const formatWall = (iso: string): string => WALL[currentLang()]().format(new Date(iso));

// ---- what the preview cannot show ----------------------------------------------------------------

/**
 * Words that reach readers but not the owner's preview of a named reader: the inbox preview line, the
 * subject a reply button prepares, and the longer name fallbacks. The send window lists them as text.
 */
export function unseenWords(m: { subject: string; subjectB?: string | null; bodyText: string; design?: EmailDesign | null }): {
  preheader: string; replies: { id: string; label: string; subject: string }[]; fallbacks: string[];
} {
  const d = m.design ?? null;
  const everything = [m.subject, m.subjectB ?? '', ...(d ? [d.preheader, designText(d)] : [m.bodyText])];
  const fallbacks = everything.flatMap((t) => [...t.matchAll(TOKEN)].map((x) => (x[2] ?? '').trim()));
  return {
    preheader: d?.preheader.trim() ?? '',
    replies: (d?.blocks ?? []).flatMap((b) => (b.type === 'button' && b.action === 'reply' && b.replySubject.trim() !== ''
      ? [{ id: b.id, label: b.label, subject: b.replySubject }] : [])),
    fallbacks: [...new Set(fallbacks.filter((f) => [...f].length > 20))],
  };
}
