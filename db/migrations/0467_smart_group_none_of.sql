-- 0467_smart_group_none_of.sql — a set of conditions of which none may hold.
-- release: stop-first
-- Nothing in the tables changes: the rule is JSON the application reads. The release before this one knows "all" and takes any
-- other word for "any", so it would fill a "none of these" group with exactly the people it leaves out, and mail them.
COMMENT ON COLUMN groups.rule IS 'domain/groups/rules.ts: conditions, or sets of them, matched all or any; the conditions of a set also none';
