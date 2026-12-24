/**
 * apps/api/src/lib/csvExport.ts — formula-safe CSV (FT-2 export).
 *
 * A cell that starts with = + - @ TAB or CR is executed as a formula by Excel/Sheets. The
 * imported file is attacker-controlled, so every exported cell is neutralised by a leading
 * apostrophe — also when the trigger follows leading whitespace or invisible bidi marks, which
 * spreadsheet apps skip over.
 */
const TRIGGER = /^[\s‎‏‪-‮⁦-⁩﻿]*[=+\-@\t\r]/;

export function safeCell(value: unknown): string {
  let s = value === null || value === undefined ? '' : String(value);
  if (TRIGGER.test(s)) s = `'${s}`;
  // `;` too: a spreadsheet set to a European locale splits on it, and the piece after it would start a cell of its own.
  if (/[",;\r\n]/.test(s)) s = `"${s.replace(/"/g, '""')}"`;
  return s;
}

export function toCsv(header: readonly string[], rows: ReadonlyArray<ReadonlyArray<unknown>>): string {
  const lines = [header, ...rows].map((r) => r.map(safeCell).join(','));
  return `﻿${lines.join('\r\n')}\r\n`;
}
