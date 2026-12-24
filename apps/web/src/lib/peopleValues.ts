/** The server keeps a date as 1985-12-03 whatever the language; how it is shown is this file's business. */
export function formatIsoDay(iso: string): string {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(iso);
  return m ? `${Number(m[3])}.${Number(m[2])}.${m[1]}` : iso;
}
export const shownField = (kind: 'text' | 'number' | 'date' | undefined, value: string | undefined): string | null =>
  (value === undefined || value === '' ? null : kind === 'date' ? formatIsoDay(value) : value);
