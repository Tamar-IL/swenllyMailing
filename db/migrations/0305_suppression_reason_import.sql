-- 0305_suppression_reason_import.sql — FT-2 Phase 1a (docs/design/20-ft2-architecture.md §9, N12).
--
-- Two new suppression reasons for the imported-person reply branch (§2.9):
--   not_requested   the person answered "לא ביקשתי" to an import invitation
--   import_declined the person answered an unsubscribe word to an import invitation
-- Both are written PERMANENT by `domain/subscribe/importReply.ts`.
--
-- ALONE in its file on purpose: `ALTER TYPE ... ADD VALUE` cannot be used in the transaction that
-- adds it, and `scripts/migrate.ts` runs each file in its own transaction (same split as 0210/0211).
ALTER TYPE suppression_reason ADD VALUE 'not_requested';
ALTER TYPE suppression_reason ADD VALUE 'import_declined';
