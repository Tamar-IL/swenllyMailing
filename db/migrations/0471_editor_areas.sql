-- 0471_editor_areas.sql — an owner may limit an editor to chosen areas.
-- release: stop-first
-- The release before does not read `areas`, so it would give a limited editor everything an editor may do.
-- NULL is an editor with no limit, which is what every editor is today. The list can only narrow (http/editorAccess.ts), and
-- only an editor can have one: a value left behind by a change of role would come back to life with the next change.
ALTER TABLE tenant_members ADD COLUMN areas text[],
  ADD CONSTRAINT tenant_members_areas CHECK (areas IS NULL OR (role = 'member' AND cardinality(areas) > 0
    AND areas <@ ARRAY['campaigns','automations','subscribers','files','reports']));
ALTER TABLE team_invites ADD COLUMN areas text[],
  ADD CONSTRAINT team_invites_areas CHECK (areas IS NULL OR (role = 'member' AND cardinality(areas) > 0
    AND areas <@ ARRAY['campaigns','automations','subscribers','files','reports']));
