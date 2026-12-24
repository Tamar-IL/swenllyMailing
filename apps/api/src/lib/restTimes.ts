/**
 * apps/api/src/lib/restTimes.ts — when a broadcast waits: Shabbat and the festivals, Jerusalem time.
 *
 * A SCHEDULING WINDOW, NOT A RULING. It is deliberately wider than any published time on both ends
 * (75 minutes before sunset on the eve, 90 minutes after sunset at the close), so that no message leaves
 * near the boundary. It states nothing about what the times are, and no screen presents it as such.
 *
 * Pure and offline: the Hebrew date comes from the platform's own calendar (`Intl`), sunset from the
 * standard solar equation, accurate to a minute or two at this latitude, which the margins absorb.
 */
const TZ = 'Asia/Jerusalem';
const LAT = 31.778, LON = 35.235;
const BEFORE_MS = 75 * 60_000, AFTER_MS = 90 * 60_000, DAY_MS = 86_400_000;

/** Festival days in the Land of Israel, by the names `Intl` gives the months. */
const FESTIVALS: Record<string, readonly number[]> = { Tishri: [1, 2, 10, 15, 22], Nisan: [15, 21], Sivan: [6] };

const hebrew = new Intl.DateTimeFormat('en-u-ca-hebrew', { timeZone: 'UTC', month: 'long', day: 'numeric' });
const civil = new Intl.DateTimeFormat('en-CA', { timeZone: TZ, year: 'numeric', month: '2-digit', day: '2-digit' });

/** A civil day is carried as its UTC noon: no time-zone arithmetic can move it to its neighbour. */
const dayOf = (at: Date): number => Date.parse(`${civil.format(at)}T12:00:00Z`);

export function isRestDay(noonUtc: number): boolean {
  const d = new Date(noonUtc);
  if (d.getUTCDay() === 6) return true;
  const parts = hebrew.formatToParts(d);
  const month = parts.find((p) => p.type === 'month')?.value ?? '';
  return FESTIVALS[month]?.includes(Number(parts.find((p) => p.type === 'day')?.value)) ?? false;
}

/** Sunset in Jerusalem on that civil day, in epoch ms. */
export function sunset(noonUtc: number): number {
  const rad = Math.PI / 180;
  const n = Math.round(noonUtc / DAY_MS - 10957.5 + 0.0008);          // days since 2000-01-01 noon
  const j = n - LON / 360;                                            // mean solar noon
  const m = (357.5291 + 0.98560028 * j) % 360;
  const c = 1.9148 * Math.sin(m * rad) + 0.02 * Math.sin(2 * m * rad) + 0.0003 * Math.sin(3 * m * rad);
  const l = (m + c + 180 + 102.9372) % 360;
  const transit = j + 0.0053 * Math.sin(m * rad) - 0.0069 * Math.sin(2 * l * rad);
  const dec = Math.asin(Math.sin(l * rad) * Math.sin(23.4397 * rad));
  const w = Math.acos((Math.sin(-0.833 * rad) - Math.sin(LAT * rad) * Math.sin(dec)) / (Math.cos(LAT * rad) * Math.cos(dec))) / rad;
  return (transit + w / 360 + 10957.5) * DAY_MS;
}

/** The instant broadcasts may leave again, or `null` when they may leave now. */
export function restUntil(at: Date): Date | null {
  const today = dayOf(at);
  const first = isRestDay(today) ? today : isRestDay(today + DAY_MS) ? today + DAY_MS : null;
  if (first === null) return null;
  if (first !== today && at.getTime() < sunset(today) - BEFORE_MS) return null;
  let last = first;
  while (isRestDay(last + DAY_MS)) last += DAY_MS;                    // Shabbat beside a festival is one wait
  const end = Math.ceil(sunset(last) + AFTER_MS);
  return at.getTime() < end ? new Date(end) : null;
}
