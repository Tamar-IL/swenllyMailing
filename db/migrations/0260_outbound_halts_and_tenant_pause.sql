-- 0260_outbound_halts_and_tenant_pause.sql -- R20-5 / R20-6 (docs/design/19-advisor-ses.md).
--
-- TWO STOP SWITCHES for outbound mail, both durable (a restart must not forget them) and both
-- cleared only by an operator, never by the code that set them or by a tenant:
--
--   1. `outbound_provider_halts` (R20-5): the PROVIDER paused sending for the whole account (SES
--      SendingPausedException). Every broadcast on every tenant waits. GLOBAL class (no tenant_id):
--      isolation is by GRANT, same as `lane_health`. One row per provider; presence = halted.
--      The row is keyed by PROVIDER, so a halt on `ses` does not stop sends after the operator
--      switches the active provider to Brevo (R20-8's fallback procedure), and switching back to
--      SES finds the halt still there until someone clears it.
--
--   2. `tenants.outbound_paused_at` / `outbound_paused_reason` (R20-6): ONE tenant's rolling
--      bounce/complaint rate crossed our breaker (3% hard bounce / 0.08% complaint, under AWS's
--      review lines of 5% / 0.1%). Its broadcasts wait; every other tenant sends. The columns are
--      guarded by a trigger: the tenant's own role (`swenlly_app`) can read them but can never
--      set or clear them -- "my broadcasts are paused" must not be something the paused tenant can
--      undo from the dashboard. The platform role (`swenlly_system`: the breaker's writer and the
--      operator CLI) is the only writer.
CREATE TABLE outbound_provider_halts (
  provider   text PRIMARY KEY CHECK (btrim(provider) <> ''),
  halted_at  timestamptz NOT NULL,
  reason     text NOT NULL CHECK (btrim(reason) <> ''),
  detail     jsonb NOT NULL DEFAULT '{}'::jsonb
);

GRANT SELECT, INSERT, UPDATE, DELETE ON outbound_provider_halts TO swenlly_system;

-- `outbound_resumed_at`: when an operator last cleared the pause. The breaker measures only from
-- here on (never from before it), so resuming a tenant does not re-trip on the very same 24 hours
-- of history that paused it; the minimum sample then has to build up again from zero.
ALTER TABLE tenants
  ADD COLUMN outbound_paused_at     timestamptz,
  ADD COLUMN outbound_paused_reason text,
  ADD COLUMN outbound_resumed_at    timestamptz,
  ADD CONSTRAINT tenants_outbound_pause_has_reason
    CHECK ((outbound_paused_at IS NULL) = (outbound_paused_reason IS NULL));

CREATE FUNCTION tenants_guard_outbound_pause() RETURNS trigger
  LANGUAGE plpgsql AS $$
BEGIN
  IF (NEW.outbound_paused_at IS DISTINCT FROM OLD.outbound_paused_at
      OR NEW.outbound_paused_reason IS DISTINCT FROM OLD.outbound_paused_reason
      OR NEW.outbound_resumed_at IS DISTINCT FROM OLD.outbound_resumed_at)
     AND current_user = 'swenlly_app' THEN
    RAISE EXCEPTION 'outbound_paused is platform-controlled (R20-6): % may not change it', current_user
      USING ERRCODE = 'insufficient_privilege';
  END IF;
  RETURN NEW;
END
$$;
CREATE TRIGGER tenants_guard_outbound_pause BEFORE UPDATE ON tenants
  FOR EACH ROW EXECUTE FUNCTION tenants_guard_outbound_pause();
