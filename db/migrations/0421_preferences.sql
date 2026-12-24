-- 0421_preferences.sql: the preference centre by mail (`domain/preferences/`). What the owner offers is in
-- tenants.settings->'preferences'; what each reader answered is here.
--
-- `preference_changes` is evidence, like a consent record: one row per answer, never changed. The row with the highest
-- `seq` since the person last joined is what holds; the row that held when a mailing was approved holds too, so an answer
-- given between approval and sending can only take a person OUT of that mailing.
CREATE TABLE preference_changes (
  seq           bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  tenant_id     uuid NOT NULL,
  subscriber_id uuid NOT NULL,
  at            timestamptz NOT NULL,
  -- Every topic this person was ever asked about, and the ones they want.
  offered       uuid[] NOT NULL DEFAULT '{}',
  picked        uuid[] NOT NULL DEFAULT '{}',
  -- Mail that is not one of the topics.
  general       boolean NOT NULL DEFAULT true,
  paused_until  timestamptz,
  from_address  citext NOT NULL,
  dmarc         auth_verdict NOT NULL,
  inbound_message_id uuid,
  their_words   text NOT NULL CHECK (length(their_words) <= 500),
  FOREIGN KEY (tenant_id, subscriber_id) REFERENCES subscribers (tenant_id, id) ON DELETE CASCADE
);
CREATE INDEX preference_changes_latest ON preference_changes (tenant_id, subscriber_id, seq DESC);

-- Every preference mail written to a person: the daily limits are counted here, and a `menu` row is the numbered list
-- as that person saw it, so "1, 3" means what it meant to them even after the owner reorders the topics.
CREATE TABLE preference_mails (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id     uuid NOT NULL,
  subscriber_id uuid NOT NULL,
  kind          text NOT NULL CHECK (kind IN ('menu', 'help', 'confirm')),
  token         text CHECK (token ~ '^[a-z2-7]{26}$'),
  items         uuid[],
  sent_at       timestamptz NOT NULL,
  FOREIGN KEY (tenant_id, subscriber_id) REFERENCES subscribers (tenant_id, id) ON DELETE CASCADE
);
CREATE INDEX preference_mails_person ON preference_mails (tenant_id, subscriber_id, sent_at DESC);
CREATE INDEX preference_mails_token ON preference_mails (tenant_id, token) WHERE token IS NOT NULL;

-- A group change a reader asked for, waiting because a mailing already approved is aimed at that group.
CREATE TABLE preference_group_waits (
  tenant_id     uuid NOT NULL,
  subscriber_id uuid NOT NULL,
  group_id      uuid NOT NULL,
  wanted        boolean NOT NULL,
  PRIMARY KEY (tenant_id, subscriber_id, group_id),
  FOREIGN KEY (tenant_id, subscriber_id) REFERENCES subscribers (tenant_id, id) ON DELETE CASCADE,
  FOREIGN KEY (tenant_id, group_id) REFERENCES groups (tenant_id, id) ON DELETE CASCADE
);

-- When the owner approved the list of a mailing, and how many people their own choice held out of it when it was made.
ALTER TABLE broadcasts ADD COLUMN approved_at timestamptz;
ALTER TABLE broadcasts ADD COLUMN held_by_choice integer NOT NULL DEFAULT 0;
ALTER TABLE broadcasts ADD COLUMN held_by_pause integer NOT NULL DEFAULT 0;
