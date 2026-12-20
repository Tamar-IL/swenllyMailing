-- 0348_assistant_model_routing.sql — model routing (docs/design/20-ft2-architecture.md section 15).
--
-- 1. `assistant_messages.model`: the model that produced an assistant row (NULL for every other role and for rows written before this
--    migration). A reasoning item is valid only for the model that made it (the provider decrypts it per model; cross-model acceptance is
--    UNVERIFIED), so the history rebuild drops a reasoning item whose row model is not the model about to be called, and fails closed on NULL.
--    The table stays append-only (0341 refuses UPDATE): the column is written at INSERT, never backfilled.
-- 2. `assistant_conversations.routed_class`: 'setup' (every conversation starts here) or 'draft' (the router moved it, and it never moves back).
--    The only writer of 'draft' is the loop, in the transaction that already holds the conversation lock.
--
-- RLS and grants: both tables are already FORCE-RLS tenant-scoped (rls.sql), and the existing table-level grants (swenlly_app, swenlly_assistant)
-- cover a new column, so no policy changes. The assistant role's privilege snapshot lists the two new columns.
-- ONE CLOCK: no default is a timestamp; 'setup' is a constant.
ALTER TABLE assistant_messages
  ADD COLUMN model text CHECK (model IS NULL OR (char_length(model) BETWEEN 1 AND 100 AND model ~ '^[A-Za-z0-9._+:-]+$'));
ALTER TABLE assistant_conversations
  ADD COLUMN routed_class text NOT NULL DEFAULT 'setup' CHECK (routed_class IN ('setup', 'draft'));
