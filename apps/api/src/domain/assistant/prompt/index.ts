/**
 * apps/api/src/domain/assistant/prompt — the assistant's prompt layer (FT-2, doc 25). The gateway imports from here only.
 * Pure constants and one pure checker: no I/O, no clock, no config, no tenant data (the leading developer message must be
 * byte-identical across tenants, doc 20 section 6.10).
 */
export { DEVELOPER_MESSAGE } from './developerMessage.ts';
export { PROMPT_VERSION } from './version.ts';
export {
  ASSISTANT_TOOLS, TOOL_NAMES, TOOL_TIERS, SHOW_CARD_KINDS, SHOW_CARD_KINDS_DOC20, SHOW_CARD_KINDS_PROPOSED, SEND_TEST_SOURCES,
} from './tools.ts';
export type { ToolName, ShowCardKind, FunctionToolDefinition } from './tools.ts';
export {
  PASTE_DIVERSION_REPLY, PHONE_OR_ID_DIVERSION_REPLY, OFF_TOPIC_REFUSAL, HALACHIC_REDIRECT, NAMES_AND_ADDRESSES_REPLY,
  LOCKED_FOOTER_REPLY, BIG_ACTION_REDIRECTS, CONVERSATION_RESTARTED_REPLY, REPLY_GUARD_REPLY, RULING_REPLY,
} from './fixedReplies.ts';
export type { BigActionKey } from './fixedReplies.ts';
export { checkReplyText } from './evalHooks.ts';
export type { ReplyViolation } from './evalHooks.ts';
