/** The two languages of the screens (design 27 §1). Mirrors `apps/web/src/i18n/lang.ts`; `apps/web/test/lang.test.ts` holds them together. */
export const LANGS = ['he', 'en'] as const;
export type Lang = (typeof LANGS)[number];
export const isLang = (v: unknown): v is Lang => (LANGS as readonly unknown[]).includes(v);
