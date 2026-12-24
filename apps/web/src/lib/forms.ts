/** apps/web/src/lib/forms.ts: the sign-up form shapes (mirroring `apps/api/src/domain/forms/`) and the small rules the screens share. */
import type { PaletteId } from './api.ts';
import { ApiError } from './api.ts';
import { fallbackMessage } from './ft2.ts';
import { forms as t } from '../i18n/index.ts';

export type FormStatus = 'draft' | 'active' | 'paused' | 'archived';
export type FormField = { kind: 'name'; label: string; required: boolean } | { kind: 'field'; fieldId: string; label: string; required: boolean };
export type FormContent = {
  title: string; intro: string; button: string; consent: string; consentTick: boolean; thanksTitle: string; thanksText: string;
  look: { layout: 'card' | 'band' | 'plain'; big: boolean; brand: boolean; palette: PaletteId; accent: string | null; font: 'modern' | 'classic'; logo: boolean };
  fields: FormField[]; groupIds: string[]; choice: { label: string; options: { groupId: string; label: string }[] } | null;
};
export type FormSummary = {
  id: string; name: string; status: FormStatus; token: string; url: string; version: number | null; unpublishedChanges: boolean; createdAt: string; updatedAt: string; lastRequestAt: string | null;
  counts: { requests: number; confirmed: number; waiting: number; declined: number; expired: number; notSent: number; existing?: number }; attention: string[];
  /** It closed itself, and why (`null`: the owner closed it, or it is open). */
  pausedReason?: string | null;
};
export type FormView = FormSummary & { content: FormContent; rev: number; missing: string[] };
export type FormList = { forms: FormSummary[]; max: number; mailAddress: string };
export type FormAnswer = { form: FormView };
export type FormShare = { url: string; mailAddress: string; business: string; title: string; html: string };
export type FormDesign = { id: string; name: string; about: string };
export type Signup = { id: string; state: 'waiting' | 'confirmed' | 'declined'; email: string; name: string | null; subscriberId: string | null; submittedAt: string; decidedAt: string | null; waitingGroups: number };
export type StatusChange = 'pause' | 'resume' | 'archive' | 'restore';

export const LIMITS = { name: 60, title: 80, intro: 400, button: 40, consent: 400, thanksTitle: 80, thanksText: 400, label: 60, fields: 10, options: 8 } as const;

export function formError(err: unknown, generic: string = t.saveFailed): string {
  return err instanceof ApiError ? t.errors[err.code] ?? fallbackMessage(err, generic) : generic;
}
export const fieldKeyOf = (f: FormField): string => (f.kind === 'name' ? 'name' : f.fieldId);
export const formPath = (id: string, tab?: 'share' | 'people'): string => `/subscribers/forms/${id}${tab ? `?tab=${tab}` : ''}`;
