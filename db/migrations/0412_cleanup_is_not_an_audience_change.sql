-- 0412 — a system cleanup is not an audience change.
-- release: compatible
-- The hourly purge of unconfirmed people removed them from their groups, which raised `membership_version` and paused every
-- scheduled mailing to the group as "the list changed". Nobody it removes could ever have received anything (PENDING is not
-- sendable), so that delete does not count. The mark is set by the sweep's own function, so every caller of it has it.
CREATE OR REPLACE FUNCTION groups_bump_membership_del() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF current_setting('swenlly.cleanup', true) = 'unsendable' THEN RETURN NULL; END IF;
  UPDATE groups g SET membership_version = g.membership_version + 1
   WHERE (g.tenant_id, g.id) IN (SELECT DISTINCT tenant_id, group_id FROM old_rows);
  RETURN NULL;
END $$;

CREATE OR REPLACE FUNCTION purge_expired_pending_subscribers(p_now timestamptz DEFAULT now())
  RETURNS integer LANGUAGE plpgsql AS $$
DECLARE n integer;
BEGIN
  PERFORM set_config('swenlly.cleanup', 'unsendable', true);   -- LOCAL to this transaction
  DELETE FROM subscribers
   WHERE status = 'PENDING' AND pending_expires_at < p_now;
  GET DIAGNOSTICS n = ROW_COUNT;
  -- The cascade's triggers have run by now; the caller's own later changes count again.
  PERFORM set_config('swenlly.cleanup', '', true);
  RETURN n;
END
$$;
