/**
 * apps/web/src/lib/assistantApi.ts — the assistant's wire types and calls (FT-2 Phase 5).
 *
 * Mirrors `apps/api/src/http/routes/assistant.ts` and `domain/assistant/service.ts` (`readTurn`). The
 * server's error body is FLAT: `{ error, message, ...detail }` (`http/kernel.ts`), so `ApiError.detail`
 * is the whole body and a running turn's id is `err.detail.turnId`.
 */
import { api, ApiError } from './api.ts';

export type AssistantConfig = {
  available: boolean;
  ownerEnabled: boolean;
  providerRetention: unknown;
  /** Added by a backend change that may not have landed: `null`/absent means "use the default". */
  messageMaxChars?: number | null;
};

export type ConversationMessage =
  | { seq: number; role: 'owner'; text: string; diverted?: false }
  | { seq: number; role: 'owner'; text: ''; diverted: true; removedLines: number }
  | { seq: number; role: 'assistant'; text: string }
  | { seq: number; role: 'card'; kind: string; id: string | null }
  | { seq: number; role: 'notice'; effects: { effect: string; ref_id: string | null }[] };

export type Conversation = { messages: ConversationMessage[]; runningTurnId: string | null };

export type TurnEvent = {
  seq: number; kind: 'effect' | 'card' | 'notice' | 'error';
  effect: string | null; refId: string | null; cardKind: string | null; code: string | null;
};
export type TurnStatus = 'running' | 'completed' | 'failed' | 'cancelled';
export type TurnView = { id: string; status: TurnStatus; code: string | null; reply: string | null; events: TurnEvent[] };

/** The server's default (`ASSISTANT_OWNER_MESSAGE_MAX_CHARS`); used until `/config` says otherwise. */
export const ASSISTANT_MESSAGE_MAX = 2000;

/** Unicode code points, the way the server counts (`[...text].length`); never `text.length`. */
export const codePoints = (text: string): number => Array.from(text).length;

export const messageMax = (config: Pick<AssistantConfig, 'messageMaxChars'> | null): number => {
  const v = config?.messageMaxChars;
  return typeof v === 'number' && Number.isFinite(v) && v > 0 ? v : ASSISTANT_MESSAGE_MAX;
};

export const fetchConfig = (signal?: AbortSignal) => api<AssistantConfig>('/api/assistant/config', signal ? { signal } : {});
export const fetchConversation = (signal?: AbortSignal) => api<Conversation>('/api/assistant/conversation', signal ? { signal } : {});
export const postMessage = (text: string) =>
  api<{ turnId: string; diverted: boolean }>('/api/assistant/messages', { method: 'POST', body: { text } });
export const fetchTurn = (id: string, after: number, signal?: AbortSignal) =>
  api<TurnView>(`/api/assistant/turns/${encodeURIComponent(id)}?after=${after}`, signal ? { signal } : {});
export const cancelTurn = (id: string) =>
  api<{ cancelRequested: boolean }>(`/api/assistant/turns/${encodeURIComponent(id)}/cancel`, { method: 'POST', body: {} });
export const deleteConversation = () => api<{ cleared: boolean }>('/api/assistant/conversation', { method: 'DELETE' });
export const setOwnerEnabled = (enabled: boolean) =>
  api<{ ownerEnabled: boolean }>('/api/settings/assistant', { method: 'PATCH', body: { enabled } });

/** The running turn a 409 `turn_in_progress` names (or a 409 from DELETE), when it names one. */
export const runningTurnOf = (err: unknown): string | null => {
  if (!(err instanceof ApiError)) return null;
  const id = err.detail['turnId'];
  return typeof id === 'string' && id.length > 0 ? id : null;
};

/** `retryAfterSeconds` on a 429, when the backend sends it; absent or nonsense means "no time". */
export const retryAfterOf = (err: unknown): number | null => {
  if (!(err instanceof ApiError)) return null;
  const v = err.detail['retryAfterSeconds'];
  return typeof v === 'number' && Number.isFinite(v) && v > 0 ? Math.ceil(v) : null;
};

export const TERMINAL: readonly TurnStatus[] = ['completed', 'failed', 'cancelled'];
