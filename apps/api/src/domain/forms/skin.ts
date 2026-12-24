/**
 * apps/api/src/domain/forms/skin.ts: the colours of a form, by its layout. The page, the code for a site and the pop-up all
 * read them here, so a design that is readable in one is readable in all. `test/unit/form-designs.test.ts` measures every pair.
 */
import { darkOf, mix, themeFor, type PaletteId, type Theme } from '../design/theme.ts';
import type { FormContent } from './model.ts';

export type Skin = {
  ground: string; ink: string; muted: string; title: string; link: string; line: string;
  /** Behind the consent sentence. The sentence is in `ink`. */
  note: string;
  button: string; buttonInk: string; hover: string; focus: string;
  /** The border of an input; the input itself is always white with dark letters. */
  field: string;
  /** The part with the title, when it has a ground of its own. */
  head: { ground: string; ink: string } | null;
};

export const FONTS = {
  modern: "Assistant,Heebo,'Segoe UI',Arial,sans-serif",
  classic: "'Frank Ruhl Libre','David Libre',David,'Times New Roman',serif",
};
/** Corners of the box and of what is in it, in px. */
export const CORNERS: Record<FormContent['look']['corners'], { box: number; field: number }> = { soft: { box: 16, field: 10 }, square: { box: 0, field: 0 }, round: { box: 28, field: 27 } };
export const FIELD_LINE = '#868d9b';

const light = (t: Theme): Skin => ({
  ground: '#ffffff', ink: t.ink, muted: t.muted, title: t.accent, link: t.accent, line: t.line, note: t.tint,
  button: t.accent, buttonInk: t.onAccent, hover: darkOf(t.accent), focus: t.accent, field: FIELD_LINE, head: null,
});

export function skinOf(layout: FormContent['look']['layout'], palette: PaletteId, accent: string | null): Skin {
  const t = themeFor(palette, accent), l = light(t);
  switch (layout) {
    case 'card': case 'plain': case 'framed': return l;
    case 'band': case 'split': return { ...l, head: { ground: t.accent, ink: t.onAccent } };
    case 'minimal': return { ...l, note: '#ffffff', field: '#6d7482' };
    case 'soft': return { ...l, ground: t.tint, note: '#ffffff', line: mix(t.accent, '#ffffff', 0.75), field: '#6d7482' };
    case 'bold': return {
      ground: t.accent, ink: '#ffffff', muted: '#ffffff', title: '#ffffff', link: '#ffffff', line: mix(t.accent, '#ffffff', 0.35), note: mix(t.accent, '#000000', 0.2),
      button: '#ffffff', buttonInk: t.accent, hover: t.tint, focus: '#ffffff', field: '#ffffff', head: null,
    };
    case 'dark': {
      const ground = darkOf(t.accent);
      return {
        ground, ink: '#ffffff', muted: '#c9ced8', title: '#ffffff', link: '#ffffff', line: mix(ground, '#ffffff', 0.28), note: mix(ground, '#ffffff', 0.1),
        button: t.tint, buttonInk: t.accent, hover: '#ffffff', focus: '#ffffff', field: '#ffffff', head: null,
      };
    }
  }
}
