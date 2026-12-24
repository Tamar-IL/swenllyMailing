-- 0387_automation_repeat.sql — going through an automation again, when the owner chose it.
--
-- NULL = once per person, as before. N = again when they come back, if at least N months passed since they last started.
-- Each time is its own `occurrence`: 0, 1, 2 (a yearly automation keeps the year). The unique key on `broadcast_recipients`
-- therefore still says "each person, each message, once each time".
ALTER TABLE automations
  ADD COLUMN repeat_months integer CHECK (repeat_months BETWEEN 1 AND 24),
  -- Only somebody who comes back after this instant: switching the choice on never reaches back in time.
  ADD COLUMN repeat_since  timestamptz,
  ADD CONSTRAINT automations_repeat_shape CHECK (repeat_months IS NULL OR trigger_kind::text NOT IN ('fixed_date', 'yearly_date'));

ALTER TABLE automation_runs
  DROP CONSTRAINT automation_runs_occurrence_check,
  ADD CONSTRAINT automation_runs_occurrence_check CHECK (occurrence BETWEEN 0 AND 2300);
ALTER TABLE broadcast_recipients
  DROP CONSTRAINT broadcast_recipients_occurrence_check,
  ADD CONSTRAINT broadcast_recipients_occurrence_check CHECK (occurrence BETWEEN 0 AND 2300);
