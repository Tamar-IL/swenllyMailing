/**
 * apps/api/src/domain/assistant/prompt/version.ts — the prompt version (FT-2, doc 25).
 *
 * `assistant_conversations.prompt_version` is compared with this on every turn; a mismatch archives the conversation and
 * starts a new one (doc 20 section 6.8), because the history is append-only and byte-stable. So: bump this string on ANY
 * change to the developer message, a tool definition (name, description, schema, order), or the fixed replies the developer
 * message quotes, and re-run the Phase 6 eval (doc 25 section 5). Format: `ft2-<n>`.
 */
export const PROMPT_VERSION = 'ft2-10';
