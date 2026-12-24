/** apps/web/src/lib/integrations.ts — Integrations without a screen: what the server answers, and its codes as words. */
import { codeOf, fallbackMessage } from './ft2.ts';
import { integrations as t } from '../i18n/index.ts';
import type { Scope } from '../i18n/heIntegrations.ts';

export type KeyView = {
  id: string; name: string; hint: string; scopes: Scope[]; state: 'active' | 'expired' | 'revoked' | 'owner_gone';
  createdAt: string; createdBy: string | null; expiresAt: string | null; lastUsedAt: string | null; revokedAt: string | null;
};
export type KeyList = { keys: KeyView[]; max: number; expiryDays: number[]; baseUrl: string; invites: InvitesView };
/** Confirmation mails of the account's keys and forms today, and whether the keys were stopped. */
export type InvitesView = { pausedAt: string | null; pausedReason: string | null; usedToday: number; roomToday: number };
export type EndpointView = {
  id: string; url: string; events: string[]; status: 'active' | 'paused'; pausedReason: 'owner' | 'failures' | null; pausedAt: string | null;
  failing: boolean; lastSuccessAt: string | null; lastFailureAt: string | null; lastError: string | null; createdAt: string; previousSecretUntil: string | null;
};
export type EndpointList = { endpoints: EndpointView[]; max: number; events: string[] };
export type DeliveryView = {
  id: string; event: string; at: string; test: boolean; status: 'pending' | 'delivered' | 'failed' | 'skipped'; attempts: number;
  lastAttemptAt: string | null; nextAttemptAt: string | null; httpStatus: number | null; error: string | null; durationMs: number | null;
};
export type DeliveryPage = { rows: DeliveryView[]; nextCursor: string | null };

export const integrationError = (err: unknown): string => t.errors[codeOf(err) ?? ''] ?? fallbackMessage(err, t.common.generic);
export const hostOf = (url: string): string => { try { return new URL(url).hostname; } catch { return url; } };
/** Why a delivery did not arrive, in words. The number the other system answered helps whoever looks after it. */
export const reasonOf = (d: Pick<DeliveryView, 'error' | 'httpStatus'>): string | null =>
  (d.error === null ? null : d.error === 'http_error' && d.httpStatus !== null ? t.hooks.httpStatus(d.httpStatus) : t.hooks.reason[d.error] ?? t.hooks.reason['connection_failed']!);
