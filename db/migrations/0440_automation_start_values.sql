-- 0440_automation_start_values.sql — more ways for an automation to start. Alone in its file: a new enum value cannot be
-- used in the transaction that adds it.
-- release: compatible
-- (values only; nothing writes them until 0441 and the release after it are in place)
ALTER TYPE automation_trigger ADD VALUE IF NOT EXISTS 'left_group';
ALTER TYPE automation_trigger ADD VALUE IF NOT EXISTS 'field_set';
ALTER TYPE automation_trigger ADD VALUE IF NOT EXISTS 'form_confirmed';
ALTER TYPE automation_trigger ADD VALUE IF NOT EXISTS 'date_offset';
ALTER TYPE automation_trigger ADD VALUE IF NOT EXISTS 'quiet';
