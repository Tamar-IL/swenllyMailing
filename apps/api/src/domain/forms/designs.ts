/** apps/api/src/domain/forms/designs.ts: the ready-made starting forms. Their words are in `i18n/forms.he.ts`. */
import { FORM_DESIGN_TEXT_HE, FORM_PAGE_HE } from '../../i18n/forms.he.ts';
import { DEFAULT_PLACE, type FormContent, type FormPlace } from './model.ts';

export type FormDesignId = keyof typeof FORM_DESIGN_TEXT_HE;
/** What people look for in the gallery. */
export type FormUse = 'general' | 'shop' | 'letter' | 'event' | 'service';
type Look = Pick<FormContent['look'], 'layout' | 'palette' | 'font'> & Partial<Pick<FormContent['look'], 'big' | 'accent' | 'corners' | 'align'>>;
type Design = { use: FormUse; look: Look; place?: Partial<FormPlace>; name?: true; tick?: true };

/** `accent` is a colour of the design's own; it goes through the same `themeFor` as an owner's, so it is always readable. */
const DESIGNS: Record<FormDesignId, Design> = {
  simple: { use: 'general', look: { layout: 'card', palette: 'navy', font: 'modern' } },
  sale: { use: 'shop', look: { layout: 'band', palette: 'wine', font: 'modern' }, name: true },
  weekly: { use: 'letter', look: { layout: 'plain', palette: 'slate', font: 'classic' }, name: true, tick: true },
  arrivals: { use: 'shop', look: { layout: 'band', palette: 'forest', font: 'modern' } },
  event: { use: 'event', look: { layout: 'card', palette: 'plum', font: 'classic' }, name: true, tick: true },
  counter: { use: 'shop', look: { layout: 'band', palette: 'royal', font: 'modern', big: true } },
  panel: { use: 'general', look: { layout: 'split', palette: 'royal', font: 'classic' }, name: true },
  lesson: { use: 'letter', look: { layout: 'framed', palette: 'gold', font: 'classic', corners: 'square', align: 'center' }, name: true },
  invitation: { use: 'event', look: { layout: 'dark', palette: 'gold', font: 'classic', corners: 'square', align: 'center' }, name: true },
  fullcolour: { use: 'shop', look: { layout: 'bold', palette: 'teal', accent: '#0b6b5a', font: 'modern', corners: 'round', align: 'center' } },
  clean: { use: 'general', look: { layout: 'minimal', palette: 'slate', font: 'modern', align: 'center' } },
  service: { use: 'service', look: { layout: 'soft', palette: 'teal', font: 'modern' }, name: true },

  article: { use: 'letter', look: { layout: 'soft', palette: 'slate', font: 'classic', corners: 'square' }, place: { kind: 'embedded' } },
  sidebar: { use: 'general', look: { layout: 'card', palette: 'forest', font: 'modern', corners: 'square' }, place: { kind: 'embedded' }, name: true },
  columns: { use: 'shop', look: { layout: 'split', palette: 'plum', font: 'modern' }, place: { kind: 'embedded' } },
  footer: { use: 'general', look: { layout: 'dark', palette: 'navy', font: 'modern', corners: 'square' }, place: { kind: 'embedded' } },
  quietline: { use: 'letter', look: { layout: 'minimal', palette: 'wine', accent: '#8a3b12', font: 'modern' }, place: { kind: 'embedded' } },

  welcome: { use: 'general', look: { layout: 'card', palette: 'royal', font: 'modern' }, place: { kind: 'popup', after: 8 } },
  gift: { use: 'shop', look: { layout: 'bold', palette: 'wine', font: 'modern', corners: 'round', align: 'center' }, place: { kind: 'popup', after: 12, again: 'days', days: 30 } },
  leaving: { use: 'general', look: { layout: 'split', palette: 'teal', font: 'modern' }, place: { kind: 'popup', after: null, leave: true } },
  catalogue: { use: 'shop', look: { layout: 'split', palette: 'gold', accent: '#6b4a1e', font: 'classic', corners: 'square' }, place: { kind: 'popup', after: 15 }, name: true },
  reader: { use: 'letter', look: { layout: 'framed', palette: 'slate', font: 'classic', corners: 'square', align: 'center' }, place: { kind: 'popup', after: null, scroll: 60 } },
  register: { use: 'event', look: { layout: 'dark', palette: 'plum', font: 'modern', corners: 'round', align: 'center' }, place: { kind: 'popup', after: null }, name: true },
  quietwindow: { use: 'general', look: { layout: 'minimal', palette: 'navy', font: 'modern' }, place: { kind: 'popup', after: 20, again: 'once' } },

  cornernote: { use: 'general', look: { layout: 'soft', palette: 'gold', font: 'modern' }, place: { kind: 'corner', after: 10 } },
  cornersale: { use: 'shop', look: { layout: 'band', palette: 'wine', accent: '#a3341b', font: 'modern' }, place: { kind: 'corner', after: null, scroll: 30 } },
  cornerhelp: { use: 'service', look: { layout: 'dark', palette: 'forest', font: 'modern', corners: 'round' }, place: { kind: 'corner', after: 15, side: 'left' } },
  cornernews: { use: 'letter', look: { layout: 'card', palette: 'navy', font: 'classic', corners: 'square' }, place: { kind: 'corner', after: null, scroll: 50 } },

  topbar: { use: 'shop', look: { layout: 'bold', palette: 'wine', accent: '#8f2d10', font: 'modern' }, place: { kind: 'bar', edge: 'top', after: 1, days: 7 } },
  bottombar: { use: 'letter', look: { layout: 'soft', palette: 'navy', font: 'classic' }, place: { kind: 'bar', after: null, scroll: 20 } },
  countbar: { use: 'event', look: { layout: 'dark', palette: 'royal', font: 'modern', corners: 'round' }, place: { kind: 'bar', after: 3, again: 'visit' } },
  whitebar: { use: 'general', look: { layout: 'card', palette: 'royal', font: 'modern' }, place: { kind: 'bar', after: 5 } },
};
export const FORM_DESIGN_IDS = Object.keys(DESIGNS) as FormDesignId[];
export const isDesignId = (v: unknown): v is FormDesignId => typeof v === 'string' && Object.hasOwn(DESIGNS, v);
export const designOf = (id: FormDesignId): { kind: FormPlace['kind']; use: FormUse } => ({ kind: DESIGNS[id].place?.kind ?? 'page', use: DESIGNS[id].use });

/** `branded`: the owner chose a look of their own, so the form starts in it. */
export function contentFrom(id: FormDesignId, business: string, branded: boolean): FormContent {
  const t = FORM_DESIGN_TEXT_HE[id], d = DESIGNS[id];
  return {
    title: t.title, intro: t.intro, button: t.button, consent: t.consent(business), consentTick: d.tick === true,
    thanksTitle: t.thanksTitle, thanksText: t.thanksText,
    look: { big: false, accent: null, corners: 'soft', align: 'start', ...d.look, brand: branded, logo: true, picture: null },
    place: { ...DEFAULT_PLACE, ...d.place },
    fields: d.name ? [{ kind: 'name', label: FORM_PAGE_HE.name, required: false }] : [],
    groupIds: [], choice: null,
  };
}
