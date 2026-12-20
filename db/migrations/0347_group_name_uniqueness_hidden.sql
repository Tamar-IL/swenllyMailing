-- 0347_group_name_uniqueness_hidden.sql — FT-2 Phase 6 fix round (red team 91 RT91-04, review 82 L-1).
--
-- `UNIQUE (tenant_id, name)` made `create_group` an existence oracle for a HIDDEN group: an import-value group is named after a value
-- from a recipient column, which the assistant must never learn, yet a clash with it failed while any other clean name succeeded.
-- Uniqueness is now kept per VISIBILITY class, so a name held by a hidden group does not block a visible one (and vice versa):
--   * among visible groups (owner_typed, assistant): unique, exactly as before. The index keeps the old constraint's name, so the
--     application's unique-violation handling (`groups_tenant_id_name_key`) is unchanged.
--   * among import-value groups: unique, so the import commit's upsert still merges into one group per value.
-- The owner's own create/rename and the import commit check the OTHER class in the application (a name is still one name to the owner);
-- only the assistant's insert skips that check, which is what makes its answer independent of hidden groups.
-- No grant change: the assistant role's INSERT (tenant_id, name) on groups is as before.
ALTER TABLE groups DROP CONSTRAINT groups_tenant_id_name_key;
CREATE UNIQUE INDEX groups_tenant_id_name_key ON groups (tenant_id, name) WHERE name_origin <> 'import_value';
CREATE UNIQUE INDEX groups_tenant_id_name_hidden_key ON groups (tenant_id, name) WHERE name_origin = 'import_value';
