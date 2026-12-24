-- 0385_automation_flow_values.sql — new triggers, and a group member an automation added. Alone in its file: a new enum
-- value cannot be used in the transaction that adds it.
ALTER TYPE automation_trigger ADD VALUE IF NOT EXISTS 'any_file_requested';
ALTER TYPE automation_trigger ADD VALUE IF NOT EXISTS 'fixed_date';
ALTER TYPE automation_trigger ADD VALUE IF NOT EXISTS 'yearly_date';
ALTER TYPE group_member_source ADD VALUE IF NOT EXISTS 'automation';
