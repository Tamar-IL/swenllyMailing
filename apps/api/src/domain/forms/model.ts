/**
 * apps/api/src/domain/forms/model.ts: what a sign-up form holds, and the check every form goes through before it is stored.
 *
 * It holds words and choices, never HTML: `render.ts` escapes every string and decides the markup.
 */
import { GroupError } from '../groups/service.ts';
import { HEX, PALETTE_IDS, type PaletteId } from '../design/theme.ts';

export type FormLayout = 'card' | 'band' | 'plain';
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
  look: { layout: FormLayout; big: boolean; brand: boolean; palette: PaletteId; accent: string | null; font: 'modern' | 'classic'; logo: boolean };
  fields: FormField[];
  /** Everybody who confirms joins these. */
  groupIds: string[];
  /** The reader chooses what to hear about: each option is a group. */
  choice: { label: string; options: { groupId: string; label: string }[] } | null;
};

export const FORM_LIMITS = { name: 60, title: 80, intro: 400, button: 40, consent: 400, consentMin: 15, thanksTitle: 80, thanksText: 400, label: 60, fields: 10, groups: 10, options: 8 } as const;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

const bad = (code: string, detail: Record<string, unknown> = {}): never => { throw new GroupError(400, code, detail); };
const isObj = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);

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
  if (layout !== 'card' && layout !== 'band' && layout !== 'plain') return bad('form_invalid', { field: 'look.layout' });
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
      layout, big: lookIn['big'] === true, brand: lookIn['brand'] === true, palette: palette as PaletteId,
      accent: accent === null ? null : accent.toLowerCase(), font: lookIn['font'] === 'classic' ? 'classic' : 'modern', logo: lookIn['logo'] === true,
    },
    fields, groupIds, choice,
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
  return out;
}

export const groupsOf = (c: FormContent): string[] => [...new Set([...c.groupIds, ...(c.choice?.options.map((o) => o.groupId) ?? [])])];
export const fieldIdsOf = (c: FormContent): string[] => c.fields.flatMap((f) => (f.kind === 'field' ? [f.fieldId] : []));
