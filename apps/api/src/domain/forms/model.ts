/**
 * apps/api/src/domain/forms/model.ts: what a sign-up form holds, and the check every form goes through before it is stored.
 *
 * It holds words and choices, never HTML: `render.ts` escapes every string and decides the markup.
 */
import { GroupError } from '../groups/service.ts';
import { HEX, PALETTE_IDS, type PaletteId } from '../design/theme.ts';

export const FORM_LAYOUTS = ['card', 'band', 'plain', 'split', 'bold', 'framed', 'minimal', 'soft', 'dark'] as const;
export type FormLayout = (typeof FORM_LAYOUTS)[number];
/** Where the form lives. Every kind also has its page at `/f/<token>`: a post from anywhere ends there. */
export const FORM_KINDS = ['page', 'embedded', 'popup', 'corner', 'bar'] as const;
export type FormKind = (typeof FORM_KINDS)[number];
/** Kinds that appear by themselves on the owner's site (`popup.ts`). */
export const appears = (kind: FormKind): boolean => kind === 'popup' || kind === 'corner' || kind === 'bar';
/**
 * When, where and for whom a form of the owner's site appears. All of it is decided in the visitor's own browser. A link to the
 * form's address always opens it, whatever is written here.
 */
export type FormPlace = {
  kind: FormKind;
  /** The side of a corner form, as seen on the screen in either direction of writing. */
  side: 'right' | 'left';
  edge: 'top' | 'bottom';
  /** Seconds on the page; per cent of the page scrolled; about to leave. The first that happens. None: only by a link. */
  after: number | null; scroll: number | null; leave: boolean;
  /** Whom it already appeared to: every page, once a visit, after `days`, or never again. */
  again: 'always' | 'visit' | 'days' | 'once'; days: number;
  computer: boolean; phone: boolean;
  /** Pieces of an address: at least one of `only` (when there are any), none of `not`. */
  only: string[]; not: string[];
  /** Civil days in Israel, both included. */
  from: string | null; until: string | null;
};
export const DEFAULT_PLACE: FormPlace = { kind: 'page', side: 'right', edge: 'bottom', after: 5, scroll: null, leave: false, again: 'days', days: 14, computer: true, phone: true, only: [], not: [], from: null, until: null };
export type FormField = { kind: 'name'; label: string; required: boolean } | { kind: 'field'; fieldId: string; label: string; required: boolean };
export type FormContent = {
  title: string;
  intro: string;
  button: string;
  consent: string;
  /** The reader ticks the consent sentence; otherwise it stands above the button. Never ticked in advance. */
  consentTick: boolean;
  thanksTitle: string;
  thanksText: string;
  look: {
    layout: FormLayout; big: boolean; brand: boolean; palette: PaletteId; accent: string | null; font: 'modern' | 'classic'; logo: boolean;
    corners: 'soft' | 'square' | 'round'; align: 'start' | 'center';
    /** One of the owner's pictures, beside the form. Only the `split` layout has a place for it. */
    picture: string | null;
  };
  place: FormPlace;
  fields: FormField[];
  /** Everybody who confirms joins these. */
  groupIds: string[];
  /** The reader chooses what to hear about: each option is a group. */
  choice: { label: string; options: { groupId: string; label: string }[] } | null;
};

export const FORM_LIMITS = { name: 60, title: 80, intro: 400, button: 40, consent: 400, consentMin: 15, thanksTitle: 80, thanksText: 400, label: 60, fields: 10, groups: 10, options: 8, seconds: 600, days: 365, address: 200, addresses: 10 } as const;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

const bad = (code: string, detail: Record<string, unknown> = {}): never => { throw new GroupError(400, code, detail); };
const isObj = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);

/** A form stored before a choice existed has that choice as it always was. */
export function complete(c: FormContent): FormContent {
  return { ...c, look: { ...c.look, corners: c.look.corners ?? 'soft', align: c.look.align ?? 'start', picture: c.look.picture ?? null }, place: { ...DEFAULT_PLACE, ...c.place } };
}

/** An address or a piece of one, as the visitor's browser will compare it: readable letters, small. */
export function addressPiece(raw: string): string {
  const s = raw.trim();
  let out = s;
  try { out = decodeURI(s); } catch { /* a lone "%": compared as written */ }
  return cleanText(out).toLowerCase();
}

function parsePlace(raw: unknown): FormPlace {
  if (raw === undefined || raw === null) return DEFAULT_PLACE;
  const p = isObj(raw) ? raw : bad('form_invalid', { field: 'place' });
  const D = DEFAULT_PLACE;
  const oneOf = <T extends string>(key: string, all: readonly T[], otherwise: T): T => (p[key] === undefined ? otherwise : all.includes(p[key] as T) ? p[key] as T : bad('form_invalid', { field: `place.${key}` }));
  const number = (key: string, min: number, max: number): number => {
    const n = p[key];
    return typeof n === 'number' && Number.isInteger(n) && n >= min && n <= max ? n : bad('form_invalid', { field: `place.${key}` });
  };
  const flag = (key: 'leave' | 'computer' | 'phone'): boolean => (p[key] === undefined ? D[key] : p[key] === true);
  const pieces = (key: 'only' | 'not'): string[] => {
    const list = p[key] ?? [];
    if (!Array.isArray(list)) return bad('form_invalid', { field: `place.${key}` });
    if (list.length > FORM_LIMITS.addresses) bad('form_too_many', { field: `place.${key}`, max: FORM_LIMITS.addresses });
    return [...new Set(list.map((x: unknown) => {
      if (typeof x !== 'string') return bad('form_invalid', { field: `place.${key}` });
      if (x.length > FORM_LIMITS.address) bad('form_text_too_long', { field: `place.${key}`, max: FORM_LIMITS.address });
      // The browser compares without what follows a `#`. Cut, `/#/cart` would be `/`: every page of the site.
      if (x.includes('#')) bad('form_invalid', { field: `place.${key}` });
      return addressPiece(x);
    }).filter((x) => x !== ''))];
  };
  const day = (key: 'from' | 'until'): string | null => {
    const v = p[key] ?? null;
    if (v === null) return null;
    // A day that is in no calendar comes back from `Date` as another one.
    if (typeof v !== 'string' || !/^20\d\d-\d\d-\d\d$/.test(v) || Number.isNaN(Date.parse(v)) || new Date(v).toISOString().slice(0, 10) !== v) return bad('form_invalid', { field: `place.${key}` });
    return v;
  };
  return {
    kind: oneOf('kind', FORM_KINDS, D.kind), side: oneOf('side', ['right', 'left'], D.side), edge: oneOf('edge', ['top', 'bottom'], D.edge),
    after: p['after'] === undefined ? D.after : p['after'] === null ? null : number('after', 0, FORM_LIMITS.seconds),
    scroll: p['scroll'] === undefined || p['scroll'] === null ? null : number('scroll', 1, 100), leave: flag('leave'),
    again: oneOf('again', ['always', 'visit', 'days', 'once'], D.again), days: p['days'] === undefined ? D.days : number('days', 1, FORM_LIMITS.days),
    computer: flag('computer'), phone: flag('phone'), only: pieces('only'), not: pieces('not'), from: day('from'), until: day('until'),
  };
}

/** One line, or lines kept when `multi`. Invisible and control characters go: they could make the text read as something it is not. */
export function cleanText(raw: unknown, multi = false): string {
  if (typeof raw !== 'string') return '';
  const s = raw.normalize('NFC').replace(/\p{Cf}/gu, '').replace(/\r\n?/g, '\n');
  return multi
    ? s.replace(/[^\S\n]+/g, ' ').replace(/[\p{Cc}]/gu, (c) => (c === '\n' ? c : ' ')).replace(/ *\n */g, '\n').replace(/\n{3,}/g, '\n\n').trim()
    : s.replace(/[\p{Cc}\s]+/gu, ' ').trim();
}

export function parseFormName(raw: unknown): string {
  const name = cleanText(raw);
  if (name === '') bad('form_name_required');
  if (name.length > FORM_LIMITS.name) bad('form_text_too_long', { field: 'name', max: FORM_LIMITS.name });
  return name;
}

/** The shape and the lengths. An empty title or sentence may be SAVED (the owner is still writing); `missingForPublish` keeps it from going live. */
export function parseContent(raw: unknown): FormContent {
  if (!isObj(raw)) return bad('form_invalid', { field: 'content' });
  const text = (key: 'title' | 'intro' | 'button' | 'consent' | 'thanksTitle' | 'thanksText', multi = false): string => {
    const s = cleanText(raw[key], multi);
    if (s.length > FORM_LIMITS[key]) bad('form_text_too_long', { field: key, max: FORM_LIMITS[key] });
    return s;
  };
  const label = (v: unknown, field: string): string => {
    const s = cleanText(v);
    if (s.length > FORM_LIMITS.label) bad('form_text_too_long', { field, max: FORM_LIMITS.label });
    return s;
  };
  const id = (v: unknown, field: string): string => (typeof v === 'string' && UUID.test(v) ? v.toLowerCase() : bad('form_invalid', { field }));

  const lookIn = isObj(raw['look']) ? raw['look'] : bad('form_invalid', { field: 'look' });
  const layout = lookIn['layout'];
  const palette = lookIn['palette'];
  const accent = lookIn['accent'] ?? null;
  if (!FORM_LAYOUTS.includes(layout as FormLayout)) return bad('form_invalid', { field: 'look.layout' });
  if (!PALETTE_IDS.includes(palette as PaletteId)) return bad('form_invalid', { field: 'look.palette' });
  if (accent !== null && (typeof accent !== 'string' || !HEX.test(accent.toLowerCase()))) return bad('form_invalid', { field: 'look.accent' });

  const fieldsIn = Array.isArray(raw['fields']) ? raw['fields'] : bad('form_invalid', { field: 'fields' });
  if (fieldsIn.length > FORM_LIMITS.fields) bad('form_too_many', { field: 'fields', max: FORM_LIMITS.fields });
  const fields = fieldsIn.map((f: unknown): FormField => {
    if (!isObj(f)) return bad('form_invalid', { field: 'fields' });
    const base = { label: label(f['label'], 'fields'), required: f['required'] === true };
    if (f['kind'] === 'name') return { kind: 'name', ...base };
    if (f['kind'] === 'field') return { kind: 'field', fieldId: id(f['fieldId'], 'fields'), ...base };
    return bad('form_invalid', { field: 'fields' });
  });
  if (new Set(fields.map((f) => (f.kind === 'name' ? 'name' : f.fieldId))).size !== fields.length) bad('form_invalid', { field: 'fields' });

  const ids = Array.isArray(raw['groupIds']) ? raw['groupIds'] : bad('form_invalid', { field: 'groupIds' });
  const groupIds = [...new Set(ids.map((g: unknown) => id(g, 'groupIds')))];
  if (groupIds.length > FORM_LIMITS.groups) bad('form_too_many', { field: 'groupIds', max: FORM_LIMITS.groups });

  let choice: FormContent['choice'] = null;
  if (raw['choice'] !== null && raw['choice'] !== undefined) {
    const c = isObj(raw['choice']) ? raw['choice'] : bad('form_invalid', { field: 'choice' });
    const options = Array.isArray(c['options']) ? c['options'] : bad('form_invalid', { field: 'choice' });
    if (options.length > FORM_LIMITS.options) bad('form_too_many', { field: 'choice', max: FORM_LIMITS.options });
    choice = {
      label: label(c['label'], 'choice'),
      options: options.map((o: unknown) => (isObj(o) ? { groupId: id(o['groupId'], 'choice'), label: label(o['label'], 'choice') } : bad('form_invalid', { field: 'choice' }))),
    };
    if (new Set(choice.options.map((o) => o.groupId)).size !== choice.options.length) bad('form_invalid', { field: 'choice' });
  }

  return {
    title: text('title'), intro: text('intro', true), button: text('button'), consent: text('consent', true),
    consentTick: raw['consentTick'] === true, thanksTitle: text('thanksTitle'), thanksText: text('thanksText', true),
    look: {
      layout: layout as FormLayout, big: lookIn['big'] === true, brand: lookIn['brand'] === true, palette: palette as PaletteId,
      accent: accent === null ? null : accent.toLowerCase(), font: lookIn['font'] === 'classic' ? 'classic' : 'modern', logo: lookIn['logo'] === true,
      corners: lookIn['corners'] === 'square' || lookIn['corners'] === 'round' ? lookIn['corners'] : 'soft', align: lookIn['align'] === 'center' ? 'center' : 'start',
      picture: lookIn['picture'] === undefined || lookIn['picture'] === null ? null : id(lookIn['picture'], 'look.picture'),
    },
    place: parsePlace(raw['place']), fields, groupIds, choice,
  };
}

/** What still has to be written before readers may see the form. Names of parts, for the screen to point at. */
export function missingForPublish(c: FormContent): string[] {
  const out: string[] = [];
  if (c.title === '') out.push('title');
  if (c.button === '') out.push('button');
  if (c.consent.length < FORM_LIMITS.consentMin) out.push('consent');
  if (c.thanksTitle === '') out.push('thanksTitle');
  if (c.fields.some((f) => f.label === '')) out.push('fields');
  if (c.choice && (c.choice.label === '' || c.choice.options.length === 0 || c.choice.options.some((o) => o.label === ''))) out.push('choice');
  if (appears(c.place.kind)) {
    if (!c.place.computer && !c.place.phone) out.push('screens');
    if (c.place.from !== null && c.place.until !== null && c.place.from > c.place.until) out.push('dates');
  }
  return out;
}

export const groupsOf = (c: FormContent): string[] => [...new Set([...c.groupIds, ...(c.choice?.options.map((o) => o.groupId) ?? [])])];
export const fieldIdsOf = (c: FormContent): string[] => c.fields.flatMap((f) => (f.kind === 'field' ? [f.fieldId] : []));
