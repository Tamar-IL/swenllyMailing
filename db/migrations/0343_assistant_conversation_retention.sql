-- 0343_assistant_conversation_retention.sql — FT-2 Phase 4 (docs/design/20-ft2-architecture.md §6.8, O9/M11): the
-- assistant conversation retention sweep. `ASSISTANT_CONVERSATION_RETENTION_DAYS` (default 90) after the last activity.
--
-- WHAT IS DELETED: the conversation row. `assistant_messages`, `assistant_turns` and (through the turn) `assistant_turn_events`
-- go with it by their ON DELETE CASCADE foreign keys, so no message text outlives its conversation.
-- WHAT IS KEPT: `assistant_usage`. It has no FK to a turn or conversation on purpose (0341): it is the cost ledger the daily and
-- monthly caps and the platform budget read, and it holds counts and micro-USD, never text. Deleting it with the chat would let a
-- tenant's cost window forget what it already spent.
-- NEVER A LIVE TURN: a conversation with a `running` turn that is still inside its deadline is skipped, so the sweep can never
-- pull the rows out from under the turn loop. A `running` turn PAST its deadline cannot be live (the loop stops at the deadline and
-- the watchdog fails it on the next poll), so it does not pin the conversation: otherwise a crashed turn on an abandoned
-- conversation would keep the owner's text past the period we state in the disclosure.
-- ONE CLOCK: the cutoff is `p_now - retention`, and `last_active_at` is written by the application from the injected clock.
-- SECURITY INVOKER: runs as swenlly_app inside withTenant(), so RLS bounds each call to one tenant. swenlly_assistant gets no
-- DELETE anywhere (privilege snapshot) and no EXECUTE on this function.
CREATE FUNCTION purge_expired_assistant_conversations(retention interval, p_now timestamptz DEFAULT now())
  RETURNS integer LANGUAGE plpgsql AS $$
DECLARE n integer;
BEGIN
  DELETE FROM assistant_conversations c
   WHERE c.last_active_at < p_now - retention
     AND NOT EXISTS (SELECT 1 FROM assistant_turns t
                      WHERE t.tenant_id = c.tenant_id AND t.conversation_id = c.id
                        AND t.status = 'running' AND t.deadline_at >= p_now);
  GET DIAGNOSTICS n = ROW_COUNT;
  RETURN n;
END
$$;
COMMENT ON FUNCTION purge_expired_assistant_conversations(interval, timestamptz) IS
  'Retention sweep for assistant conversations (cascades to messages, turns, events; keeps the usage ledger; skips a live turn). Tenant-scoped: run inside withTenant().';
