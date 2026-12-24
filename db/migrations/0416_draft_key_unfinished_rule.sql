-- 0416_draft_key_unfinished_rule.sql — one draft per message, and one rule for what is unfinished.
--
-- client_key: the page names a new message before it is saved. A create whose answer was lost is sent again with the same
-- name and finds the draft it made, instead of making a second one.
ALTER TABLE broadcasts ADD COLUMN client_key uuid;
ALTER TABLE broadcasts ADD CONSTRAINT broadcasts_client_key_once UNIQUE (tenant_id, client_key);

-- How many parts are unfinished: NULL = none, 0 = a designed message with nothing in it yet. The assistant and the test
-- send need the number and must not need the words.
ALTER TABLE broadcasts ADD COLUMN unfinished_count int
  GENERATED ALWAYS AS (CASE WHEN unfinished IS NULL THEN NULL ELSE jsonb_array_length(unfinished -> 'blocks') END) STORED;

-- The look is kept beside the draft only while there is nothing else to carry it. Every writer gets this rule, the
-- assistant (which cannot read or write the column) included: words arriving in an empty message end its emptiness.
-- The same rule is `settleUnfinished` in domain/design/unfinished.ts, so that a repeated save is seen to change nothing.
CREATE FUNCTION broadcasts_settle_unfinished() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF NEW.design IS NOT NULL THEN NEW.unfinished := NEW.unfinished - 'frame'; END IF;
  IF jsonb_array_length(NEW.unfinished -> 'blocks') = 0 AND (NEW.design IS NOT NULL OR NEW.body_text ~ '\S') THEN NEW.unfinished := NULL; END IF;
  RETURN NEW;
END $$;
-- Named to run first: the others compare what this one leaves.
CREATE TRIGGER broadcasts_a_settle_unfinished BEFORE INSERT OR UPDATE OF design, body_text, unfinished ON broadcasts
  FOR EACH ROW WHEN (NEW.unfinished IS NOT NULL) EXECUTE FUNCTION broadcasts_settle_unfinished();
