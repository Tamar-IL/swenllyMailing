-- 0325 (FT-2 Phase 2, decision P2-4b): a group carries a membership version, bumped by the database
-- whenever a member is added or removed (a manual change, an import commit, a subscriber erasure
-- cascade). The broadcast digest binds it, so a membership change after the send modal was rendered
-- makes the commit a 409 `content_changed`. Statement-level triggers: a 10 000-row import bumps once.
-- One clock: no timestamp is involved. The version is a counter, never read as a time.
ALTER TABLE groups ADD COLUMN membership_version bigint NOT NULL DEFAULT 0;

CREATE FUNCTION groups_bump_membership_ins() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  UPDATE groups g SET membership_version = g.membership_version + 1
   WHERE (g.tenant_id, g.id) IN (SELECT DISTINCT tenant_id, group_id FROM new_rows);
  RETURN NULL;
END $$;
CREATE FUNCTION groups_bump_membership_del() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  UPDATE groups g SET membership_version = g.membership_version + 1
   WHERE (g.tenant_id, g.id) IN (SELECT DISTINCT tenant_id, group_id FROM old_rows);
  RETURN NULL;
END $$;

CREATE TRIGGER group_members_bump_ins AFTER INSERT ON group_members
  REFERENCING NEW TABLE AS new_rows FOR EACH STATEMENT EXECUTE FUNCTION groups_bump_membership_ins();
CREATE TRIGGER group_members_bump_del AFTER DELETE ON group_members
  REFERENCING OLD TABLE AS old_rows FOR EACH STATEMENT EXECUTE FUNCTION groups_bump_membership_del();
