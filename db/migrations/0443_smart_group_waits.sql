-- 0443_smart_group_waits.sql — when somebody came into a smart group, or went out of it, while a waiting mailing held its list still
-- (docs/design/26 section 4.7).
-- release: compatible
-- (a new column and a new table the release before neither reads nor writes)

-- The last time the rule was asked, whether or not the list could follow. `rule_synced_at` stays what the owner reads: the list is of that time.
ALTER TABLE groups ADD COLUMN rule_looked_at timestamptz;

-- One row for a person the rule would move and the held list does not: a member = on their way out, anybody else = on their way in.
-- `since` = when that was first seen. Gone when the list follows the rule again.
CREATE TABLE smart_group_waits (
  tenant_id     uuid NOT NULL,
  group_id      uuid NOT NULL,
  subscriber_id uuid NOT NULL,
  since         timestamptz NOT NULL,
  PRIMARY KEY (tenant_id, group_id, subscriber_id),
  FOREIGN KEY (tenant_id, group_id)      REFERENCES groups (tenant_id, id) ON DELETE CASCADE,
  FOREIGN KEY (tenant_id, subscriber_id) REFERENCES subscribers (tenant_id, id) ON DELETE CASCADE
);
CREATE INDEX smart_group_waits_by_person ON smart_group_waits (tenant_id, subscriber_id);
