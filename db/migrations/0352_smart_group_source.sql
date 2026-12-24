-- 0352_smart_group_source.sql — a member a RULE put in a group. Alone in its file: a new enum value cannot be used in
-- the transaction that adds it.
ALTER TYPE group_member_source ADD VALUE IF NOT EXISTS 'rule';
