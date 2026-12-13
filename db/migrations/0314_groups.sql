-- 0314_groups.sql — FT-2 Phase 1a (docs/design/20-ft2-architecture.md §3.1, critic M7): the groups
-- schema moves into the import migration set because the import commit writes `group_members`.
-- Phase 1a ships the tables and import-time assignment only; the Groups screen, manual membership
-- and broadcast-to-group are Phase 2. Membership is STATIC and owner-chosen (decision O6): no
-- live rule, no segmentation back door.
CREATE TYPE group_name_origin AS ENUM ('owner_typed', 'assistant', 'import_value');
CREATE TYPE group_member_source AS ENUM ('import', 'manual');

CREATE TABLE groups (
  id                     uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id              uuid NOT NULL REFERENCES tenants (id) ON DELETE CASCADE,
  name                   citext NOT NULL CHECK (length(name) BETWEEN 1 AND 40),
  name_origin            group_name_origin NOT NULL,
  -- The ONLY name column the assistant may ever read (§6.4): an import value can be recipient data.
  assistant_visible_name citext GENERATED ALWAYS AS
                           (CASE WHEN name_origin <> 'import_value' THEN name END) STORED,
  owner_saved_at         timestamptz,
  created_at             timestamptz NOT NULL DEFAULT now(),
  archived_at            timestamptz,
  UNIQUE (tenant_id, name),
  UNIQUE (tenant_id, id),
  -- owner and import groups are owner-saved by construction.
  CONSTRAINT groups_owner_saved_unless_assistant CHECK (name_origin = 'assistant' OR owner_saved_at IS NOT NULL)
);

CREATE TABLE group_members (
  tenant_id     uuid NOT NULL,
  group_id      uuid NOT NULL,
  subscriber_id uuid NOT NULL,
  source        group_member_source NOT NULL,
  source_ref    uuid,
  added_at      timestamptz NOT NULL,
  PRIMARY KEY (tenant_id, group_id, subscriber_id),
  FOREIGN KEY (tenant_id, group_id)      REFERENCES groups (tenant_id, id) ON DELETE CASCADE,
  FOREIGN KEY (tenant_id, subscriber_id) REFERENCES subscribers (tenant_id, id) ON DELETE CASCADE
);
CREATE INDEX group_members_by_subscriber ON group_members (tenant_id, subscriber_id);
