-- 0450_design_blocks_two.sql: no change to a table. It exists for its answer below.
--
-- A stored design may now hold a price list, details, steps, big numbers, a soft section or a new palette, and a stored form
-- one of the new kinds and layouts. The release before it refuses those rows, so it must not run beside this one or be brought
-- back over them: a scheduled message using them would not go out.
-- release: stop-first
COMMENT ON COLUMN broadcasts.design IS 'The designed message as parseDesign (domain/design/model.ts) stored it. New block kinds since 0450.';
