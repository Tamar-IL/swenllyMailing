-- 0408_moves_and_fair_webhooks.sql — two things: who came and went, kept as it happens; and webhooks that take turns.
-- release: stop-first
-- (its trigger runs on every confirmation and removal, and fails until the policies that follow the migrations are in place)
--
-- 1. A person's row holds the LAST time they joined, left and bounced. Somebody who left and came back had their first stay
-- written over, somebody who complained was counted twice, and somebody who never answered the invitation was counted as
-- leaving. Here is one row for each time a person became active and each time they stopped, written with the change itself,
-- so joined - left - bounced IS the change in the number of active people, for any stretch of days.
CREATE TABLE subscriber_moves (
  id            bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  tenant_id     uuid NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  subscriber_id uuid NOT NULL,
  kind          text NOT NULL CHECK (kind IN ('joined','left','bounced')),
  at            timestamptz NOT NULL,
  FOREIGN KEY (tenant_id, subscriber_id) REFERENCES subscribers (tenant_id, id) ON DELETE CASCADE
);
CREATE INDEX subscriber_moves_at     ON subscriber_moves (tenant_id, at) INCLUDE (kind, subscriber_id);
CREATE INDEX subscriber_moves_person ON subscriber_moves (tenant_id, subscriber_id);

CREATE FUNCTION record_subscriber_move() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE was boolean := TG_OP = 'UPDATE' AND OLD.status = 'ACTIVE';
BEGIN
  IF NEW.status = 'ACTIVE' AND NOT was THEN
    INSERT INTO subscriber_moves (tenant_id, subscriber_id, kind, at) VALUES (NEW.tenant_id, NEW.id, 'joined', coalesce(NEW.activated_at, NEW.status_changed_at));
  ELSIF was AND NEW.status = 'BOUNCED' THEN
    INSERT INTO subscriber_moves (tenant_id, subscriber_id, kind, at) VALUES (NEW.tenant_id, NEW.id, 'bounced', coalesce(NEW.bounced_at, NEW.status_changed_at));
  ELSIF was AND NEW.status <> 'ACTIVE' THEN
    INSERT INTO subscriber_moves (tenant_id, subscriber_id, kind, at)
    VALUES (NEW.tenant_id, NEW.id, 'left', CASE WHEN NEW.status = 'UNSUBSCRIBED' THEN coalesce(NEW.unsubscribed_at, NEW.status_changed_at) ELSE NEW.status_changed_at END);
  END IF;
  RETURN NULL;
END $$;
CREATE TRIGGER record_subscriber_move AFTER INSERT OR UPDATE OF status ON subscribers
  FOR EACH ROW WHEN (NOT NEW.is_test) EXECUTE FUNCTION record_subscriber_move();

-- What the rows still say: one stay each, the last one. It ended at the first thing that ended it.
-- backfill:start
INSERT INTO subscriber_moves (tenant_id, subscriber_id, kind, at)
SELECT s.tenant_id, s.id, m.kind, m.at
  FROM subscribers s
  CROSS JOIN LATERAL (SELECT CASE WHEN s.unsubscribed_at >= s.activated_at THEN s.unsubscribed_at END AS u, CASE WHEN s.bounced_at >= s.activated_at THEN s.bounced_at END AS b) e
  CROSS JOIN LATERAL (
    SELECT 'joined' AS kind, s.activated_at AS at
    UNION ALL
    SELECT CASE WHEN e.b IS NOT NULL AND (e.u IS NULL OR e.b < e.u) THEN 'bounced' WHEN e.u IS NOT NULL THEN 'left' WHEN s.status = 'BOUNCED' THEN 'bounced' ELSE 'left' END,
           coalesce(least(e.u, e.b), greatest(s.status_changed_at, s.activated_at))
     WHERE s.status <> 'ACTIVE') m
 WHERE s.activated_at IS NOT NULL AND NOT s.is_test;
-- backfill:end

-- The reports no longer read these.
DROP INDEX subscribers_joined_at;
DROP INDEX subscribers_bounced_at;

-- 2. The webhook lane asks "whose turn is it" (Queue.claimFairly): the accounts with something waiting, the oldest of each,
-- and how many each had in the last minute.
CREATE INDEX jobs_webhook_ready  ON jobs (tenant_id, run_after, id) WHERE kind = 'deliver_webhook' AND state = 'queued';
CREATE INDEX jobs_webhook_recent ON jobs (tenant_id, completed_at)  WHERE kind = 'deliver_webhook' AND completed_at IS NOT NULL;
