-- 0406_webhooks.sql — telling the owner's own system that something happened.
--
-- THE EVENT IS RECORDED BY THE DATABASE, in the transaction of the change it reports. A status moves in seven places in the
-- code (confirm, one-click, reply, dashboard, bulk, bounce, complaint); a call at each would be forgotten at the eighth. The
-- trigger sees them all, and a rolled-back change leaves no event behind.
--
-- NO PERSONAL DETAILS HERE. A delivery names the row it is about and the time; the address is read from the live row when the
-- message is built, so this log can be kept and shown without holding anybody's address.
CREATE TABLE webhook_endpoints (
  id                   uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id            uuid NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  created_by_user_id   uuid REFERENCES users(id) ON DELETE SET NULL,
  url                  text NOT NULL CHECK (url ~ '^https://' AND length(url) <= 500),
  events               text[] NOT NULL CHECK (cardinality(events) >= 1 AND events <@ ARRAY[
                         'subscriber.joined','subscriber.unsubscribed','subscriber.bounced','subscriber.complained','mailing.finished']),
  status               text NOT NULL DEFAULT 'active' CHECK (status IN ('active','paused')),
  paused_reason        text CHECK (paused_reason IN ('owner','failures')),
  paused_at            timestamptz,
  consecutive_failures integer NOT NULL DEFAULT 0 CHECK (consecutive_failures >= 0),
  -- While the address is failing nothing is tried before this moment, so a dead address costs one attempt, not one per event.
  retry_not_before     timestamptz,
  last_success_at      timestamptz,
  last_failure_at      timestamptz,
  last_error_code      text,
  -- The signing secret, sealed (lib/envelope.ts). The previous one still signs until `previous_until`, so a rotation loses nothing.
  secret               jsonb NOT NULL,
  previous_secret      jsonb,
  previous_until       timestamptz,
  created_at           timestamptz NOT NULL,
  updated_at           timestamptz NOT NULL,
  UNIQUE (tenant_id, id),
  CHECK ((status = 'paused') = (paused_reason IS NOT NULL)),
  CHECK ((previous_secret IS NULL) = (previous_until IS NULL))
);
CREATE INDEX webhook_endpoints_by_tenant ON webhook_endpoints (tenant_id, created_at, id);

CREATE TABLE webhook_deliveries (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id       uuid NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  endpoint_id     uuid NOT NULL,
  event_type      text NOT NULL,
  -- A subscriber or a mailing. No foreign key: the log outlives the row, and an id alone names nobody.
  subject_id      uuid,
  occurred_at     timestamptz NOT NULL,
  is_test         boolean NOT NULL DEFAULT false,
  status          text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending','delivered','failed','skipped')),
  attempts        integer NOT NULL DEFAULT 0,
  last_attempt_at timestamptz,
  next_attempt_at timestamptz,
  http_status     integer,
  error_code      text,
  duration_ms     integer,
  UNIQUE (tenant_id, id),
  FOREIGN KEY (tenant_id, endpoint_id) REFERENCES webhook_endpoints (tenant_id, id) ON DELETE CASCADE
);
CREATE INDEX webhook_deliveries_newest ON webhook_deliveries (tenant_id, endpoint_id, occurred_at DESC, id DESC);
CREATE INDEX webhook_deliveries_age ON webhook_deliveries (tenant_id, occurred_at);

-- SECURITY INVOKER: it runs as the role that made the change, under the same row policies. `p_at` is the time the change itself
-- carries (the injected clock), and it is also when the job may run: one clock.
CREATE FUNCTION record_webhook_event(p_tenant uuid, p_event text, p_subject uuid, p_at timestamptz) RETURNS void
LANGUAGE plpgsql AS $$
BEGIN
  WITH d AS (
    INSERT INTO webhook_deliveries (tenant_id, endpoint_id, event_type, subject_id, occurred_at)
    SELECT e.tenant_id, e.id, p_event, p_subject, p_at FROM webhook_endpoints e
     WHERE e.tenant_id = p_tenant AND e.status = 'active' AND p_event = ANY (e.events)
    RETURNING id)
  INSERT INTO jobs (kind, tenant_id, payload, idempotency_key, run_after, max_attempts)
  SELECT 'deliver_webhook', p_tenant, jsonb_build_object('deliveryId', d.id), 'webhook:' || d.id || ':1', p_at, 6 FROM d;
END $$;

CREATE FUNCTION webhook_on_subscriber() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'UPDATE' AND OLD.status = NEW.status THEN RETURN NULL; END IF;
  IF NEW.status = 'ACTIVE' THEN
    PERFORM record_webhook_event(NEW.tenant_id, 'subscriber.joined', NEW.id, NEW.activated_at);
  ELSIF NEW.status = 'UNSUBSCRIBED' THEN
    PERFORM record_webhook_event(NEW.tenant_id, 'subscriber.unsubscribed', NEW.id, coalesce(NEW.unsubscribed_at, NEW.status_changed_at));
  ELSIF NEW.status = 'BOUNCED' THEN
    PERFORM record_webhook_event(NEW.tenant_id, 'subscriber.bounced', NEW.id, coalesce(NEW.bounced_at, NEW.status_changed_at));
  END IF;
  RETURN NULL;
END $$;
CREATE TRIGGER webhook_on_subscriber AFTER INSERT OR UPDATE OF status ON subscribers
  FOR EACH ROW WHEN (NOT NEW.is_test AND NEW.status <> 'PENDING') EXECUTE FUNCTION webhook_on_subscriber();

CREATE FUNCTION webhook_on_complaint() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE v_id uuid;
BEGIN
  -- Once per person: a provider reports a complaint for each message, and the first one already ends it for good.
  IF EXISTS (SELECT 1 FROM delivery_events d WHERE d.tenant_id = NEW.tenant_id AND d.email = NEW.email AND d.event_type = 'complaint' AND d.id <> NEW.id) THEN RETURN NULL; END IF;
  SELECT id INTO v_id FROM subscribers WHERE tenant_id = NEW.tenant_id AND email = NEW.email AND NOT is_test;
  IF v_id IS NOT NULL THEN PERFORM record_webhook_event(NEW.tenant_id, 'subscriber.complained', v_id, NEW.occurred_at); END IF;
  RETURN NULL;
END $$;
CREATE TRIGGER webhook_on_complaint AFTER INSERT ON delivery_events
  FOR EACH ROW WHEN (NEW.event_type = 'complaint') EXECUTE FUNCTION webhook_on_complaint();

CREATE FUNCTION webhook_on_mailing() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  PERFORM record_webhook_event(NEW.tenant_id, 'mailing.finished', NEW.id, NEW.completed_at);
  RETURN NULL;
END $$;
CREATE TRIGGER webhook_on_mailing AFTER UPDATE OF status ON broadcasts
  FOR EACH ROW WHEN (NEW.status = 'sent' AND OLD.status <> 'sent' AND NOT NEW.is_self_test AND NEW.automation_id IS NULL AND NEW.completed_at IS NOT NULL)
  EXECUTE FUNCTION webhook_on_mailing();
