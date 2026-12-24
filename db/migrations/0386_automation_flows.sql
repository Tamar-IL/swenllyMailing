-- 0386_automation_flows.sql — conditions, exits and actions in automations (docs/design/26 section 4).
--
-- A flow is a list of steps, each timed from the trigger. A message step is still a broadcast row and its id IS the
-- broadcast's id; everything about its place in the flow lives here and only here. Each person going through is a RUN, so
-- a condition is answered once, an action happens once, and "who left, where and why" is a fact and not a guess.
-- UNIQUE on `broadcast_recipients` stays the thing that makes "each person gets each message once" true.

-- ---- triggers ---------------------------------------------------------------------------------
ALTER TABLE automations
  -- A fixed date: everyone on the list at that instant.
  ADD COLUMN trigger_at      timestamptz,
  -- A yearly date: the key of a date field, as the custom-fields module names it. Opaque here.
  ADD COLUMN trigger_field   text CHECK (length(trigger_field) BETWEEN 1 AND 100),
  -- The plan stopped somebody at the last sweep; what the screen says instead of a silent gap.
  ADD COLUMN plan_limited_at timestamptz,
  DROP CONSTRAINT automations_trigger_shape;
ALTER TABLE automations ADD CONSTRAINT automations_trigger_shape CHECK (
  (trigger_kind = 'joined_group') = (trigger_group_id IS NOT NULL)
  AND (trigger_kind = 'file_requested') = (trigger_file_id IS NOT NULL)
  AND (trigger_kind = 'fixed_date') = (trigger_at IS NOT NULL)
  AND (trigger_kind = 'yearly_date') = (trigger_field IS NOT NULL));

-- ---- steps ------------------------------------------------------------------------------------
CREATE TABLE automation_steps (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id     uuid NOT NULL,
  automation_id uuid NOT NULL,
  kind          text NOT NULL CHECK (kind IN ('message', 'check', 'add_to_group', 'remove_from_group', 'notify_owner')),
  -- Orders steps that share a time.
  position      integer NOT NULL CHECK (position >= 1),
  -- After the trigger, not after the previous step: one instant to reason about, and paths rejoin by themselves.
  delay_minutes integer NOT NULL CHECK (delay_minutes BETWEEN 0 AND 525600),
  -- Only people who enter after this instant get the step (the application's clock).
  since         timestamptz NOT NULL,
  -- One level: a step inside a path belongs to a condition and is never one itself.
  parent_id     uuid,
  path          text CHECK (path IN ('yes', 'no')),
  broadcast_id  uuid,
  check_kind    text CHECK (check_kind IN ('file', 'group', 'message')),
  group_id      uuid,
  file_id       uuid,      -- NULL on a file condition = any file
  message_id    uuid,
  note          text CHECK (length(note) BETWEEN 1 AND 200),
  last_told_at  timestamptz,
  UNIQUE (tenant_id, id),
  UNIQUE (tenant_id, automation_id, id),
  UNIQUE (automation_id, position),
  FOREIGN KEY (tenant_id, automation_id) REFERENCES automations (tenant_id, id) ON DELETE CASCADE,
  -- NO ACTION, so that deleting a whole automation, where everything goes in one statement, still works.
  FOREIGN KEY (tenant_id, automation_id, parent_id) REFERENCES automation_steps (tenant_id, automation_id, id),
  FOREIGN KEY (tenant_id, broadcast_id) REFERENCES broadcasts (tenant_id, id) ON DELETE CASCADE,
  FOREIGN KEY (tenant_id, message_id)   REFERENCES broadcasts (tenant_id, id),
  FOREIGN KEY (tenant_id, group_id)     REFERENCES groups (tenant_id, id),
  FOREIGN KEY (tenant_id, file_id)      REFERENCES files (tenant_id, id),
  CONSTRAINT automation_steps_place CHECK ((parent_id IS NULL) = (path IS NULL) AND (parent_id IS NULL OR kind <> 'check')),
  CONSTRAINT automation_steps_shape CHECK (
    (kind = 'message') = (broadcast_id IS NOT NULL) AND (broadcast_id IS NULL OR broadcast_id = id)
    AND (kind = 'check') = (check_kind IS NOT NULL)
    AND (group_id IS NOT NULL) = (kind IN ('add_to_group', 'remove_from_group') OR coalesce(check_kind = 'group', false))
    AND (message_id IS NOT NULL) = coalesce(check_kind = 'message', false)
    AND (file_id IS NULL OR coalesce(check_kind = 'file', false))
    AND (note IS NULL OR kind = 'notify_owner'))
);
CREATE INDEX automation_steps_by_group ON automation_steps (tenant_id, group_id) WHERE group_id IS NOT NULL;
CREATE INDEX automation_steps_by_broadcast ON automation_steps (tenant_id, broadcast_id) WHERE broadcast_id IS NOT NULL;

INSERT INTO automation_steps (id, tenant_id, automation_id, kind, position, delay_minutes, since, broadcast_id)
SELECT id, tenant_id, automation_id, 'message', step_position, delay_minutes, step_since, id FROM broadcasts WHERE automation_id IS NOT NULL;

ALTER TABLE broadcasts
  DROP CONSTRAINT broadcasts_step_shape,
  DROP CONSTRAINT broadcasts_step_since,
  DROP COLUMN step_position,
  DROP COLUMN delay_minutes,
  DROP COLUMN step_since;
CREATE INDEX broadcasts_of_automation ON broadcasts (tenant_id, automation_id) WHERE automation_id IS NOT NULL;

-- ---- exits ------------------------------------------------------------------------------------
CREATE TABLE automation_exits (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id     uuid NOT NULL,
  automation_id uuid NOT NULL,
  kind          text NOT NULL CHECK (kind IN ('file', 'group')),
  file_id       uuid,      -- NULL = any file
  group_id      uuid,
  FOREIGN KEY (tenant_id, automation_id) REFERENCES automations (tenant_id, id) ON DELETE CASCADE,
  FOREIGN KEY (tenant_id, group_id)      REFERENCES groups (tenant_id, id),
  FOREIGN KEY (tenant_id, file_id)       REFERENCES files (tenant_id, id),
  CONSTRAINT automation_exits_shape CHECK ((kind = 'group') = (group_id IS NOT NULL) AND (kind = 'file' OR file_id IS NULL)),
  UNIQUE NULLS NOT DISTINCT (automation_id, kind, file_id, group_id)
);
CREATE INDEX automation_exits_by_group ON automation_exits (tenant_id, group_id) WHERE group_id IS NOT NULL;

-- ---- runs -------------------------------------------------------------------------------------
CREATE TABLE automation_runs (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id     uuid NOT NULL,
  automation_id uuid NOT NULL,
  subscriber_id uuid NOT NULL,
  -- 0, or the year of a yearly automation.
  occurrence    integer NOT NULL DEFAULT 0 CHECK (occurrence = 0 OR occurrence BETWEEN 2000 AND 2300),
  -- Someone who left the list or the group and came back goes again. Capped, so nothing can go round for ever.
  round         integer NOT NULL DEFAULT 1 CHECK (round BETWEEN 1 AND 5),
  started_at    timestamptz NOT NULL,
  status        text NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'finished', 'left')),
  left_reason   text CHECK (left_reason IN ('removed', 'left_group', 'file', 'group')),
  -- Where the person is. Kept after they left: it is where they stopped. NULL while active = only waiting for the last mail to go out.
  next_step_id  uuid,
  next_due_at   timestamptz,
  created_at    timestamptz NOT NULL,
  ended_at      timestamptz,
  UNIQUE (tenant_id, id),
  UNIQUE (automation_id, subscriber_id, occurrence, round),
  FOREIGN KEY (tenant_id, automation_id) REFERENCES automations (tenant_id, id) ON DELETE CASCADE,
  FOREIGN KEY (tenant_id, subscriber_id) REFERENCES subscribers (tenant_id, id) ON DELETE CASCADE,
  FOREIGN KEY (tenant_id, next_step_id)  REFERENCES automation_steps (tenant_id, id) ON DELETE SET NULL (next_step_id),
  CONSTRAINT automation_runs_end CHECK ((status = 'active') = (ended_at IS NULL) AND (status = 'left') = (left_reason IS NOT NULL))
);
CREATE INDEX automation_runs_due ON automation_runs (automation_id, next_step_id, next_due_at) WHERE status = 'active';
CREATE INDEX automation_runs_by_subscriber ON automation_runs (tenant_id, subscriber_id);

CREATE TABLE automation_run_steps (
  tenant_id uuid NOT NULL,
  run_id    uuid NOT NULL,
  step_id   uuid NOT NULL,
  -- done; the answer of a condition; already = had this message before; late; added_later = the step is newer than the
  -- person's entry; held = a group change waiting for a scheduled mailing; unusable = the group cannot be changed any more.
  outcome   text NOT NULL CHECK (outcome IN ('done', 'yes', 'no', 'already', 'late', 'added_later', 'held', 'unusable')),
  at        timestamptz NOT NULL,
  -- notify_owner: when the owner was told about this person.
  told_at   timestamptz,
  PRIMARY KEY (run_id, step_id),
  FOREIGN KEY (tenant_id, run_id)  REFERENCES automation_runs (tenant_id, id) ON DELETE CASCADE,
  FOREIGN KEY (tenant_id, step_id) REFERENCES automation_steps (tenant_id, id) ON DELETE CASCADE
);
CREATE INDEX automation_run_steps_by_step ON automation_run_steps (step_id, outcome);

-- ---- once a year is a different message to the same person ------------------------------------
ALTER TABLE broadcast_recipients
  ADD COLUMN occurrence integer NOT NULL DEFAULT 0 CHECK (occurrence = 0 OR occurrence BETWEEN 2000 AND 2300),
  DROP CONSTRAINT broadcast_recipients_broadcast_id_subscriber_id_key,
  ADD CONSTRAINT broadcast_recipients_once UNIQUE (broadcast_id, subscriber_id, occurrence);

-- "Did this person ask for a file" is now asked per person, at every condition and exit.
CREATE INDEX file_requests_granted_by_requester ON file_requests (tenant_id, requester_email, resolved_at) WHERE state = 'granted';
