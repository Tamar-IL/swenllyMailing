-- 0340_audit_actor_assistant.sql — FT-2 Phase 4 (docs/design/20-ft2-architecture.md §6.4, §9).
-- The assistant's audit rows carry `actor_type = 'assistant'`; the `swenlly_assistant` role's INSERT policy on
-- `audit_log` accepts nothing else. Alone in its file: `ADD VALUE` cannot be used in the transaction that adds it.
ALTER TYPE audit_actor ADD VALUE IF NOT EXISTS 'assistant';
