-- 0353_smart_groups_automations.sql — rule-based groups and automatic sequences.
--
-- SMART GROUPS. A group with a `rule` has members like any other; the rule only decides who they are, when
-- `domain/groups/rules.ts` refreshes it. Everything that already protects a group send (the membership version in the
-- review digest, FOR SHARE at send time, `audience_changed`) therefore protects a smart group with no new code path.
--
-- AUTOMATIONS. A step IS a broadcast that never completes: `broadcasts.automation_id` names its automation, and
-- recipients are added to it as they become due. The four conditions of a lawful send (ACTIVE, same tenant, a live
-- `dmarc_verified` consent, not suppressed) are enforced by the triggers already on `broadcast_recipients`, the
-- footer, the unsubscribe path, the delivery events and the breaker are the ordinary ones, and
-- UNIQUE (broadcast_id, subscriber_id) is what makes "each person gets each step once" a fact and not a promise.
ALTER TABLE groups
  ADD COLUMN rule           jsonb CHECK (rule IS NULL OR jsonb_typeof(rule -> 'conditions') = 'array'),
  ADD COLUMN rule_synced_at timestamptz;

CREATE TYPE automation_trigger AS ENUM ('subscribed', 'joined_group', 'file_requested');
CREATE TYPE automation_status  AS ENUM ('draft', 'active', 'paused');

CREATE TABLE automations (
  id               uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id        uuid NOT NULL REFERENCES tenants (id) ON DELETE CASCADE,
  name             citext NOT NULL CHECK (length(btrim(name::text)) BETWEEN 1 AND 60),
  trigger_kind     automation_trigger NOT NULL,
  trigger_group_id uuid,
  trigger_file_id  uuid,
  status           automation_status NOT NULL DEFAULT 'draft',
  -- Only an event at or after this instant enrols anyone: turning an automation on never mails the existing list.
  activated_at     timestamptz,
  created_by       uuid REFERENCES users (id),
  created_at       timestamptz NOT NULL,
  updated_at       timestamptz NOT NULL,
  UNIQUE (tenant_id, id),
  UNIQUE (tenant_id, name),
  FOREIGN KEY (tenant_id, trigger_group_id) REFERENCES groups (tenant_id, id) ON DELETE RESTRICT,
  FOREIGN KEY (tenant_id, trigger_file_id)  REFERENCES files  (tenant_id, id) ON DELETE RESTRICT,
  CONSTRAINT automations_trigger_shape CHECK (
    (trigger_kind = 'joined_group') = (trigger_group_id IS NOT NULL)
    AND (trigger_kind = 'file_requested') = (trigger_file_id IS NOT NULL)),
  CONSTRAINT automations_active_since CHECK (status = 'draft' OR activated_at IS NOT NULL)
);

-- The sweep starts on the system connection, which holds no grant on a tenant table: this flag is how it knows which
-- tenants to open at all. Written only beside a status change of an automation, in the same transaction.
ALTER TABLE tenants ADD COLUMN has_active_automations boolean NOT NULL DEFAULT false;
CREATE INDEX tenants_with_automations ON tenants (id) WHERE has_active_automations;
CREATE INDEX automations_active ON automations (tenant_id) WHERE status = 'active';

ALTER TABLE broadcasts
  ADD COLUMN automation_id uuid,
  -- Order inside the automation, and the wait after the trigger (not after the previous step: one instant to reason about).
  ADD COLUMN step_position integer CHECK (step_position BETWEEN 1 AND 10),
  ADD COLUMN delay_minutes integer CHECK (delay_minutes BETWEEN 0 AND 525600),
  -- Set while the send job waits out Shabbat or a festival; what the screens show instead of a silent delay.
  ADD COLUMN held_until    timestamptz,
  ADD CONSTRAINT broadcasts_automation_fk FOREIGN KEY (tenant_id, automation_id)
    REFERENCES automations (tenant_id, id) ON DELETE CASCADE,
  ADD CONSTRAINT broadcasts_step_shape CHECK (
    (automation_id IS NULL) = (step_position IS NULL) AND (automation_id IS NULL) = (delay_minutes IS NULL)),
  -- A step goes to whoever its automation enrols. It has no audience of its own and is never a test or an A/B send.
  ADD CONSTRAINT broadcasts_step_audience CHECK (automation_id IS NULL
    OR (audience_kind IS NULL AND NOT is_self_test AND subject_b IS NULL AND status IN ('draft', 'sending')));
CREATE UNIQUE INDEX broadcasts_steps ON broadcasts (tenant_id, automation_id, step_position) WHERE automation_id IS NOT NULL;
