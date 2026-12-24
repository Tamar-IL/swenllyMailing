import type * as he from './heFormat.ts';
import type { Words } from './words.ts';

export const locale: Words<typeof he.locale> = 'en-US';
export const now = 'just now';
export const today = 'Today';
export const yesterday = 'Yesterday';
export const israelTime = 'Israel time';
export const minutesAgo = (n: number): string => (n === 1 ? '1 minute ago' : `${n} minutes ago`);
export const hoursAgo = (n: number): string => (n === 1 ? '1 hour ago' : `${n} hours ago`);
export const daysAgo = (n: number): string => (n === 1 ? 'yesterday' : `${n} days ago`);
/** `3 Sep 2026`: `03/09` would be read as March by half of the English readers. */
export const date = (day: string, month: string, year: string): string => `${Number(day)} ${month} ${year}`;
export const dayHeader = (weekday: string, dayMonth: string): string => `${weekday}, ${dayMonth}`;
