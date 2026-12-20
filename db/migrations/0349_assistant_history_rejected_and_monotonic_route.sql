-- 0349_assistant_history_rejected_and_monotonic_route.sql — model routing, critic 98 S-4 and m-4 (docs/design/20-ft2-architecture.md section 15).
--
-- 1. A new closed error code, `history_rejected`: the provider refused a REPLAYED history (a 400 about a missing reasoning item, an
--    unknown item id, or reasoning it cannot decrypt). The stored history is append-only, so the same request would fail on every later
--    turn; the loop ends the turn with this code, archives the conversation and writes the fixed restart notice (the `context_too_long`
--    recovery). `ALTER TYPE ... ADD VALUE` is not used in this file, so the one-transaction runner is fine (0210 explains the rule).
-- 2. `assistant_conversations.routed_class` may only move forward: once 'draft', never back to 'setup'. "Never switches back" was a
--    property of the loop's code; `swenlly_app` and `swenlly_assistant` hold UPDATE on the table, so it is now the database's rule too.
ALTER TYPE assistant_error_code ADD VALUE IF NOT EXISTS 'history_rejected';

CREATE FUNCTION assistant_conversations_route_monotonic() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF OLD.routed_class = 'draft' AND NEW.routed_class IS DISTINCT FROM 'draft' THEN
    RAISE EXCEPTION 'assistant_conversations.routed_class never moves back from draft: one model''s reasoning at a time in the history'
      USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER assistant_conversations_route_monotonic BEFORE UPDATE OF routed_class ON assistant_conversations
  FOR EACH ROW EXECUTE FUNCTION assistant_conversations_route_monotonic();
