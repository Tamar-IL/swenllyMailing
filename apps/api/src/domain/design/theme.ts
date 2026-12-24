/**
 * apps/api/src/domain/design/theme.ts — the colours an email design may use.
 *
 * Every palette is checked by `test/unit/design-theme.test.ts` for WCAG AA in BOTH roles the accent plays
 * (a background under `onAccent`, and text on white and on the tint). A custom accent is not trusted to
 * satisfy that: `themeFor` darkens it until it does, so an owner's pale yellow still gives readable mail.
 */
export type PaletteId = 'navy' | 'forest' | 'wine' | 'gold' | 'teal' | 'plum' | 'slate' | 'royal'
  | 'sky' | 'olive' | 'brick' | 'berry' | 'ink' | 'cream';

export type Theme = {
  accent: string;      // buttons, banner, rules; also readable as text on `card` and `tint`
  onAccent: string;    // text on the accent
  tint: string;        // soft background for callouts and prices
  page: string;        // behind the card
  card: string;
  ink: string;
  muted: string;
  line: string;
};

const NEUTRAL = { card: '#ffffff', ink: '#1f2430', muted: '#59606e', line: '#dfe3ea' };

/** `card`: the paper itself, where it is not white. */
export const PALETTES: Record<PaletteId, { accent: string; page: string; card?: string }> = {
  navy: { accent: '#1d3a6b', page: '#eef1f6' },
  forest: { accent: '#1f5c3d', page: '#eef4f0' },
  wine: { accent: '#7c1f35', page: '#f7f0f1' },
  gold: { accent: '#7d5a12', page: '#f8f4ea' },
  teal: { accent: '#0f5f66', page: '#ecf4f5' },
  plum: { accent: '#5b2a6e', page: '#f4eff7' },
  slate: { accent: '#374151', page: '#f1f3f5' },
  royal: { accent: '#2447b8', page: '#eef1fb' },
  sky: { accent: '#14688f', page: '#e9f3f8' },
  olive: { accent: '#55601c', page: '#f1f2e4' },
  brick: { accent: '#a03d17', page: '#faeee7' },
  berry: { accent: '#97205f', page: '#fbeef4' },
  ink: { accent: '#23262d', page: '#e9e9e6' },
  cream: { accent: '#74411a', page: '#ece1cd', card: '#fffaf0' },
};
export const PALETTE_IDS = Object.keys(PALETTES) as PaletteId[];

export const HEX = /^#[0-9a-f]{6}$/;

const rgb = (hex: string): [number, number, number] =>
  [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16)) as [number, number, number];
const toHex = (c: readonly number[]): string => `#${c.map((n) => Math.round(n).toString(16).padStart(2, '0')).join('')}`;
/** `t` of `b` mixed into `a`. */
export const mix = (a: string, b: string, t: number): string => {
  const [x, y] = [rgb(a), rgb(b)];
  return toHex(x.map((v, i) => v + (y[i]! - v) * t));
};

const luminance = (hex: string): number => {
  const [r, g, b] = rgb(hex).map((v) => { const c = v / 255; return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4; }) as [number, number, number];
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
};
export const contrast = (a: string, b: string): number => {
  const [x, y] = [luminance(a), luminance(b)];
  return (Math.max(x, y) + 0.05) / (Math.min(x, y) + 0.05);
};

const tintOf = (accent: string, card = '#ffffff'): string => mix(accent, card, 0.9);

/** Darken until the accent reads as text on white and on its own tint. Ends at black in the worst case. */
export function readableAccent(accent: string): string {
  let c = accent;
  for (let i = 0; i < 40 && (contrast(c, '#ffffff') < 4.5 || contrast(c, tintOf(c)) < 4.5); i++) c = mix(c, '#000000', 0.08);
  return c;
}

/** The ground of a dark banner: almost black, with a breath of the message's own colour. White on it is above 13:1. */
export const darkOf = (accent: string): string => mix('#0d0f14', accent, 0.16);

/**
 * The colours inside a tinted section: the soft background becomes the ground, and what was tinted on paper (a coupon, a
 * callout) becomes paper, so it still stands out.
 */
export const onTint = (t: Theme): Theme => ({ ...t, card: t.tint, tint: t.card, line: mix(t.line, t.accent, 0.12) });

export function themeFor(palette: PaletteId, customAccent: string | null): Theme {
  const base = PALETTES[palette];
  const accent = readableAccent(customAccent ?? base.accent);
  return {
    ...NEUTRAL, ...(base.card && !customAccent ? { card: base.card } : {}), accent, onAccent: '#ffffff', tint: tintOf(accent, customAccent ? undefined : base.card),
    page: customAccent ? mix(accent, '#ffffff', 0.93) : base.page,
  };
}
