/** apps/api/src/domain/forms/designs.ts: the ready-made starting forms. Their words are in `i18n/forms.he.ts`. */
import { FORM_DESIGN_TEXT_HE, FORM_PAGE_HE } from '../../i18n/forms.he.ts';
import type { FormContent } from './model.ts';

export type FormDesignId = keyof typeof FORM_DESIGN_TEXT_HE;
type Look = Pick<FormContent['look'], 'layout' | 'big' | 'palette' | 'font'> & { name: boolean; tick: boolean };
const LOOKS: Record<FormDesignId, Look> = {
  simple: { layout: 'card', big: false, palette: 'navy', font: 'modern', name: false, tick: false },
  sale: { layout: 'band', big: false, palette: 'wine', font: 'modern', name: true, tick: false },
  weekly: { layout: 'plain', big: false, palette: 'slate', font: 'classic', name: true, tick: true },
  arrivals: { layout: 'band', big: false, palette: 'forest', font: 'modern', name: false, tick: false },
  event: { layout: 'card', big: false, palette: 'plum', font: 'classic', name: true, tick: true },
  counter: { layout: 'band', big: true, palette: 'royal', font: 'modern', name: false, tick: false },
};
export const FORM_DESIGN_IDS = Object.keys(LOOKS) as FormDesignId[];
export const isDesignId = (v: unknown): v is FormDesignId => typeof v === 'string' && Object.hasOwn(LOOKS, v);

/** `branded`: the owner chose a look of their own, so the form starts in it. */
export function contentFrom(id: FormDesignId, business: string, branded: boolean): FormContent {
  const t = FORM_DESIGN_TEXT_HE[id], l = LOOKS[id];
  return {
    title: t.title, intro: t.intro, button: t.button, consent: t.consent(business), consentTick: l.tick,
    thanksTitle: t.thanksTitle, thanksText: t.thanksText,
    look: { layout: l.layout, big: l.big, brand: branded, palette: l.palette, accent: null, font: l.font, logo: true },
    fields: l.name ? [{ kind: 'name', label: FORM_PAGE_HE.name, required: false }] : [],
    groupIds: [], choice: null,
  };
}
