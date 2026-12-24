/**
 * apps/web/src/lib/zone.ts — the clock the business works by (Settings, `שעון`). Set once with the signed-in identity; every
 * time on the screens and every time an owner types is on it. Evidence (`format.ts` `formatEvidence`) stays on Israel's clock
 * and says so, because a third party reads it.
 */
export const ISRAEL = 'Asia/Jerusalem';

let zone = ISRAEL;
const valid = (z: string): boolean => { try { new Intl.DateTimeFormat('en-US', { timeZone: z }); return true; } catch { return false; } };

export const businessZone = (): string => zone;
export const setBusinessZone = (z: string | undefined): void => { zone = z && valid(z) ? z : ISRAEL; };

/** One formatter for each zone and shape, built when first needed. */
export function zoned(locale: string, options: Intl.DateTimeFormatOptions): (z?: string) => Intl.DateTimeFormat {
  const made = new Map<string, Intl.DateTimeFormat>();
  return (z = zone) => {
    let f = made.get(z);
    if (!f) made.set(z, f = new Intl.DateTimeFormat(locale, { ...options, timeZone: z }));
    return f;
  };
}

