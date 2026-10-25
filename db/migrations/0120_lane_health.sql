-- 0120_lane_health.sql — S-6 (critic, `docs/review/25-critic.md`) / advisor memo §5
-- (`docs/design/12-advisor-memo.md`): "the delivery lane is pluggable" is architectural
-- readiness, not a fallback, until something actually EXERCISES each lane end to end and says
-- so. This is the storage for `domain/delivery/canary.ts`'s per-run results.
--
-- GLOBAL class (architecture §5's third class): no `tenant_id` at all — a canary run is a
-- platform-operational fact ("is the public-link lane healthy right now"), not a tenant's data.
-- No RLS to apply; isolation is by GRANT, same as `storage_accounts` (0002).
CREATE TYPE lane_canary_status AS ENUM ('healthy', 'failed', 'skipped');

CREATE TABLE lane_health (
  id              bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  -- The domain's LaneId ('public-link' | 'private-share' | 'attachment'), not the `delivery_lane`
  -- enum's snake_case DB spelling (`LANE_DB_ID` in `domain/delivery/lane.ts`) — this table is read
  -- by the worker/healthz layer, which speaks the domain's ids, never the schema's.
  lane_id         text NOT NULL CHECK (lane_id IN ('public-link', 'private-share', 'attachment')),
  status          lane_canary_status NOT NULL,
  checked_at      timestamptz NOT NULL DEFAULT now(),
  latency_ms      integer,
  throughput_kbps double precision,
  detail          jsonb NOT NULL DEFAULT '{}'::jsonb
);

-- What `/healthz` and the scheduler both want: "the most recent row per lane". DESC so a plain
-- `ORDER BY checked_at DESC LIMIT 1 per lane_id` (a DISTINCT ON query) is an index scan.
CREATE INDEX lane_health_latest ON lane_health (lane_id, checked_at DESC);

GRANT SELECT, INSERT ON lane_health TO swenlly_system;
