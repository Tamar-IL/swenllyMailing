-- 0382_unsubscribe_reasons_and_notices.sql

-- Why somebody left, when they chose to say so in one word after they were already removed. No address and no text: a
-- reason code and a day's instant. `subscriber_id` is only there so one person counts once, and goes with the person.
CREATE TABLE unsubscribe_reasons (
  id             uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id      uuid NOT NULL REFERENCES tenants (id) ON DELETE CASCADE,
  subscriber_id  uuid NOT NULL,
  reason         text NOT NULL CHECK (reason IN ('too_many', 'not_relevant', 'did_not_ask', 'other')),
  at             timestamptz NOT NULL,
  UNIQUE (tenant_id, subscriber_id),
  FOREIGN KEY (tenant_id, subscriber_id) REFERENCES subscribers (tenant_id, id) ON DELETE CASCADE
);
CREATE INDEX unsubscribe_reasons_by_time ON unsubscribe_reasons (tenant_id, at);

-- When each person last opened the bell. One row per person per business.
CREATE TABLE notice_seen (
  tenant_id  uuid NOT NULL REFERENCES tenants (id) ON DELETE CASCADE,
  user_id    uuid NOT NULL REFERENCES users (id) ON DELETE CASCADE,
  seen       jsonb NOT NULL DEFAULT '{}'::jsonb CHECK (jsonb_typeof(seen) = 'object'),
  updated_at timestamptz NOT NULL,
  PRIMARY KEY (tenant_id, user_id)
);
