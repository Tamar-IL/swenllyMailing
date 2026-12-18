-- 0345_assistant_test_send_owner.sql — FT-2 Phase 4 fix round (QA 80 B-1).
--
-- 0342's `test_sends_assistant_insert` forced `requested_by_user_id` to NULL, and the send job resolves the recipient from that id
-- (the owner's login address), so an assistant-requested test never had a recipient and always failed `address_not_verified`.
--
-- The trigger now records WHO the assistant is working for, from the server side only: the user of the conversation the assistant
-- transaction was opened for (`app.conversation_id`, set by `withAssistant()` from a validated UUID, never from model input),
-- and only if that conversation belongs to the row's own tenant. `verified_address_id` stays NULL, so the recipient the job
-- resolves is that owner's own LOGIN address and nothing else; the assistant still cannot choose an address (it has no grant on
-- the column and the trigger overwrites it anyway). No conversation context -> NULL -> the job fails closed, as before.
-- CREATE OR REPLACE changes the function body only; no table, column or privilege changes.
CREATE OR REPLACE FUNCTION test_sends_assistant_insert() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  NEW.requested_by := 'assistant';
  NEW.verified_address_id := NULL;
  NEW.requested_by_user_id := (
    SELECT c.user_id FROM assistant_conversations c
     WHERE c.id = NULLIF(current_setting('app.conversation_id', true), '')::uuid AND c.tenant_id = NEW.tenant_id);
  RETURN NEW;
END $$;
