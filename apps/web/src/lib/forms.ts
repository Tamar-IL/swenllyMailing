/** apps/web/src/lib/forms.ts: the sign-up form shapes (mirroring `apps/api/src/domain/forms/`) and the small rules the screens share. */
import type { PaletteId } from './api.ts';
import { ApiError } from './api.ts';
import { fallbackMessage } from './ft2.ts';
import { forms as t } from '../i18n/index.ts';

export type FormStatus = 'draft' | 'active' | 'paused' | 'archived';
export type FormField = { kind: 'name'; label: string; required: boolean } | { kind: 'field'; fieldId: string; label: string; required: boolean };
export type FormLayout = 'card' | 'band' | 'plain' | 'split' | 'bold' | 'framed' | 'minimal' | 'soft' | 'dark';
export type FormKind = 'page' | 'embedded' | 'popup' | 'corner' | 'bar';
export type FormUse = 'general' | 'shop' | 'letter' | 'event' | 'service';
export type FormPlace = {
  kind: FormKind; side: 'right' | 'left'; edge: 'top' | 'bottom';
  after: number | null; scroll: number | null; leave: boolean; again: 'always' | 'visit' | 'days' | 'once'; days: number;
  computer: boolean; phone: boolean; only: string[]; not: string[]; from: string | null; until: string | null;
};
export type FormContent = {
  title: string; intro: string; button: string; consent: string; consentTick: boolean; thanksTitle: string; thanksText: string;
  look: {
    layout: FormLayout; big: boolean; brand: boolean; palette: PaletteId; accent: string | null; font: 'modern' | 'classic'; logo: boolean;
    corners: 'soft' | 'square' | 'round'; align: 'start' | 'center'; picture: string | null;
  };
  place: FormPlace;
  fields: FormField[]; groupIds: string[]; choice: { label: string; options: { groupId: string; label: string }[] } | null;
};
export type FormSummary = {
  id: string; name: string; status: FormStatus; kind: FormKind; token: string; url: string; version: number | null; unpublishedChanges: boolean; createdAt: string; updatedAt: string; lastRequestAt: string | null;
  counts: { requests: number; confirmed: number; waiting: number; declined: number; expired: number; notSent: number; existing?: number }; attention: string[];
  /** It closed itself, and why (`null`: the owner closed it, or it is open). */
  pausedReason?: string | null;
  /** In the list: the code for the site changed since it was copied here. */
  codeOld?: boolean;
};
export type FormView = FormSummary & { content: FormContent; rev: number; missing: string[] };
export type FormList = { forms: FormSummary[]; max: number; mailAddress: string };
export type FormAnswer = { form: FormView };
export type FormShare = {
  url: string; mailAddress: string; business: string; title: string; kind: FormKind; html: string;
  /** Names this exact code; it also stands in the code's first line. */
  mark: string; scriptHash: string | null; leftOut: ('logo' | 'picture')[];
  /** The last time the owner copied the code here, and whether it is still the same code. What is on the site we cannot know. */
  copied: { at: string; same: boolean } | null;
};
export type FormDesign = { id: string; name: string; about: string; kind: FormKind; use: FormUse };
export type Signup = { id: string; state: 'waiting' | 'confirmed' | 'declined'; email: string; name: string | null; subscriberId: string | null; submittedAt: string; decidedAt: string | null; waitingGroups: number };
export type StatusChange = 'pause' | 'resume' | 'archive' | 'restore';

export const LIMITS = { name: 60, title: 80, intro: 400, button: 40, consent: 400, thanksTitle: 80, thanksText: 400, label: 60, fields: 10, options: 8, seconds: 600, days: 365, address: 200, addresses: 10 } as const;

export const FORM_KINDS: readonly FormKind[] = ['page', 'embedded', 'popup', 'corner', 'bar'];
export const FORM_USES: readonly FormUse[] = ['general', 'shop', 'letter', 'event', 'service'];
export const FORM_LAYOUTS: readonly FormLayout[] = ['card', 'band', 'plain', 'split', 'bold', 'framed', 'minimal', 'soft', 'dark'];
/** Kinds that open by themselves on the owner's site. */
export const appears = (kind: FormKind): boolean => kind === 'popup' || kind === 'corner' || kind === 'bar';

export function formError(err: unknown, generic: string = t.saveFailed): string {
  return err instanceof ApiError ? t.errors[err.code] ?? fallbackMessage(err, generic) : generic;
}
export const fieldKeyOf = (f: FormField): string => (f.kind === 'name' ? 'name' : f.fieldId);
export const formPath = (id: string, tab?: 'share' | 'people'): string => `/subscribers/forms/${id}${tab ? `?tab=${tab}` : ''}`;
