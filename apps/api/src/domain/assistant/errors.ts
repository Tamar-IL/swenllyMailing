/** apps/api/src/domain/assistant/errors.ts — the closed error codes an owner or a log may ever see (doc 20 section 6.12).
 *  Mirrors the `assistant_error_code` enum in migration 0341; a test pins the two together. */
export const ASSISTANT_ERROR_CODES = [
  'provider_unavailable', 'rate_limited', 'overloaded', 'timeout', 'deadline', 'cancelled', 'refused',
  'context_too_long', 'egress_blocked', 'cost_cap_upgrade', 'cost_cap_top_plan', 'cost_cap_platform',
  'disabled', 'owner_off', 'result_rejected', 'internal', 'history_rejected',
] as const;
export type AssistantErrorCode = (typeof ASSISTANT_ERROR_CODES)[number];

export class AssistantError extends Error {
  readonly code: AssistantErrorCode;
  /** Closed extra fields the HTTP layer may return with the code (the running turn of a 409). Never provider text. */
  readonly detail: { turnId?: string; retryAfterSeconds?: number };
  constructor(code: AssistantErrorCode, detail: { turnId?: string; retryAfterSeconds?: number } = {}) { super(code); this.name = 'AssistantError'; this.code = code; this.detail = detail; }
}
