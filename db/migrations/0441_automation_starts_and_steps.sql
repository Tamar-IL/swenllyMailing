-- 0441_automation_starts_and_steps.sql — what the new starts and steps need (docs/design/26 section 4.6).
-- release: stop-first
-- (the trigger on group_members runs on every removal from a group, and fails until the policies that follow the migrations
--  are in place; and the old release cannot run an automation with one of the new starts or steps)

-- ---- starts -----------------------------------------------------------------------------------
ALTER TABLE automations
  ADD COLUMN trigger_form_id uuid,
  -- field_set: the value it must be set to, in its canonical text. NULL = any value.
  ADD COLUMN trigger_value   text CHECK (length(trigger_value) BETWEEN 1 AND 200),
  -- date_offset: days from the date, before it when negative. quiet: how many days without a sign of life.
  ADD COLUMN trigger_days    integer,
  -- A form is never deleted as a row (its status says so), so this holds what a consent record may name too.
  ADD CONSTRAINT automations_trigger_form FOREIGN KEY (tenant_id, trigger_form_id) REFERENCES signup_forms (tenant_id, id),
  DROP CONSTRAINT automations_trigger_shape,
  DROP CONSTRAINT automations_repeat_shape;
ALTER TABLE automations
  ADD CONSTRAINT automations_trigger_shape CHECK (
    (trigger_kind::text IN ('joined_group', 'left_group')) = (trigger_group_id IS NOT NULL)
    AND (trigger_kind::text = 'file_requested') = (trigger_file_id IS NOT NULL)
    AND (trigger_kind::text = 'fixed_date') = (trigger_at IS NOT NULL)
    AND (trigger_kind::text IN ('yearly_date', 'date_offset', 'field_set')) = (trigger_field IS NOT NULL)
    AND (trigger_kind::text = 'form_confirmed') = (trigger_form_id IS NOT NULL)
    AND (trigger_kind::text IN ('date_offset', 'quiet')) = (trigger_days IS NOT NULL)
    AND (trigger_value IS NULL OR trigger_kind::text = 'field_set')
    AND (trigger_kind::text <> 'date_offset' OR trigger_days BETWEEN -365 AND 365)
    AND (trigger_kind::text <> 'quiet' OR trigger_days BETWEEN 7 AND 730)),
  -- A date brings each person in once for each date they have, so "again" has no meaning there.
  ADD CONSTRAINT automations_repeat_shape CHECK (repeat_months IS NULL OR trigger_kind::text NOT IN ('fixed_date', 'yearly_date', 'date_offset'));
CREATE INDEX automations_by_form ON automations (tenant_id, trigger_form_id) WHERE trigger_form_id IS NOT NULL;

-- ---- steps ------------------------------------------------------------------------------------
ALTER TABLE automation_steps
  ADD COLUMN field_id      uuid,
  -- set_field: the canonical value.
  ADD COLUMN field_value   text CHECK (length(field_value) BETWEEN 1 AND 200),
  -- move_to_group: the group they are taken out of; `group_id` is the one they are put in.
  ADD COLUMN from_group_id uuid,
  ADD CONSTRAINT automation_steps_field FOREIGN KEY (tenant_id, field_id) REFERENCES subscriber_fields (tenant_id, id),
  ADD CONSTRAINT automation_steps_from_group FOREIGN KEY (tenant_id, from_group_id) REFERENCES groups (tenant_id, id),
  DROP CONSTRAINT automation_steps_kind_check,
  DROP CONSTRAINT automation_steps_place,
  DROP CONSTRAINT automation_steps_shape;
ALTER TABLE automation_steps
  ADD CONSTRAINT automation_steps_kind_check CHECK (kind IN ('message', 'check', 'add_to_group', 'remove_from_group', 'move_to_group', 'set_field', 'clear_field', 'notify_owner')),
  -- A condition may stand inside a path of another one. How deep is the domain's rule (flow.ts, MAX_DEPTH).
  ADD CONSTRAINT automation_steps_place CHECK ((parent_id IS NULL) = (path IS NULL) AND parent_id IS DISTINCT FROM id),
  ADD CONSTRAINT automation_steps_shape CHECK (
    (kind = 'message') = (broadcast_id IS NOT NULL) AND (broadcast_id IS NULL OR broadcast_id = id)
    AND (kind = 'check') = (check_kind IS NOT NULL)
    AND (group_id IS NOT NULL) = (kind IN ('add_to_group', 'remove_from_group', 'move_to_group') OR coalesce(check_kind = 'group', false))
    AND (from_group_id IS NOT NULL) = (kind = 'move_to_group') AND (from_group_id IS NULL OR from_group_id <> group_id)
    AND (field_id IS NOT NULL) = (kind IN ('set_field', 'clear_field'))
    AND (field_value IS NOT NULL) = (kind = 'set_field')
    AND (message_id IS NOT NULL) = coalesce(check_kind = 'message', false)
    AND (file_id IS NULL OR coalesce(check_kind = 'file', false))
    AND (note IS NULL OR kind = 'notify_owner'));
CREATE INDEX automation_steps_by_from_group ON automation_steps (tenant_id, from_group_id) WHERE from_group_id IS NOT NULL;
CREATE INDEX automation_steps_by_field ON automation_steps (tenant_id, field_id) WHERE field_id IS NOT NULL;

-- ---- runs -------------------------------------------------------------------------------------
ALTER TABLE automation_runs
  DROP CONSTRAINT automation_runs_left_reason_check,
  -- came_back: back in the group whose leaving started it. field_changed: the field says something else now.
  -- date_changed: the date it counts from was changed. active_again: a sign of life after "quiet for N days".
  ADD CONSTRAINT automation_runs_left_reason_check CHECK (left_reason IN ('removed', 'left_group', 'file', 'group', 'came_back', 'field_changed', 'date_changed', 'active_again')),
  DROP CONSTRAINT automation_runs_occurrence_check,
  -- date_offset: the date itself, as days since 2000-01-01, so a date that is moved is another event and one that is not is the same.
  ADD CONSTRAINT automation_runs_occurrence_check CHECK (occurrence BETWEEN 0 AND 73100);
ALTER TABLE broadcast_recipients
  DROP CONSTRAINT broadcast_recipients_occurrence_check,
  ADD CONSTRAINT broadcast_recipients_occurrence_check CHECK (occurrence BETWEEN 0 AND 73100);

-- ---- who left a group, and when ---------------------------------------------------------------
-- A membership that ended leaves no row behind, so the last leaving is kept here: only for groups whose leaving starts an
-- automation that was switched on, one row for a person and a group. Written by a trigger, so that no way out of a group
-- (by hand, in bulk, by a rule, by the reader's own choice, by a flow) can be forgotten.
CREATE TABLE group_departures (
  tenant_id     uuid NOT NULL,
  group_id      uuid NOT NULL,
  subscriber_id uuid NOT NULL,
  left_at       timestamptz NOT NULL,
  PRIMARY KEY (tenant_id, group_id, subscriber_id),
  FOREIGN KEY (tenant_id, group_id)      REFERENCES groups (tenant_id, id) ON DELETE CASCADE,
  FOREIGN KEY (tenant_id, subscriber_id) REFERENCES subscribers (tenant_id, id) ON DELETE CASCADE
);
CREATE INDEX group_departures_by_person ON group_departures (tenant_id, subscriber_id);

-- The time is the application's clock, which every tenant transaction carries as `app.now` (db/pool.ts). A command-line tool
-- that has no clock of its own falls back to the database's, like the audit log.
CREATE FUNCTION record_group_departures() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  INSERT INTO group_departures (tenant_id, group_id, subscriber_id, left_at)
  -- Through the person and the group: when either is being deleted there is nothing to note.
  SELECT gone.tenant_id, gone.group_id, gone.subscriber_id, coalesce(nullif(current_setting('app.now', true), '')::timestamptz, now())
    FROM gone
    JOIN subscribers s ON s.tenant_id = gone.tenant_id AND s.id = gone.subscriber_id
    JOIN groups g      ON g.tenant_id = gone.tenant_id AND g.id = gone.group_id
   WHERE EXISTS (SELECT 1 FROM automations a WHERE a.tenant_id = gone.tenant_id AND a.trigger_group_id = gone.group_id
                    AND a.trigger_kind::text = 'left_group' AND a.activated_at IS NOT NULL)
  ON CONFLICT (tenant_id, group_id, subscriber_id) DO UPDATE SET left_at = greatest(group_departures.left_at, EXCLUDED.left_at);
  RETURN NULL;
END $$;
CREATE TRIGGER record_group_departures AFTER DELETE ON group_members
  REFERENCING OLD TABLE AS gone FOR EACH STATEMENT EXECUTE FUNCTION record_group_departures();
