-- 0008_dashboard_views.sql — the read paths AC-D1 needs, as views.
--
-- SECURITY INVOKER IS NOT OPTIONAL. A PostgreSQL view runs with the privileges of its OWNER by
-- default, and swenlly_owner owns these views — so a default view would be a hole straight
-- through every RLS policy in db/policies/rls.sql. `security_invoker = true` (PG15+) makes the
-- underlying tables see swenlly_app and its app.tenant_id. apps/api/test/arch/rls.test.ts fails
-- the build if any view is missing it.

-- AC-D1: "subscriber count by consent status". Test subscribers (D12) are excluded, so proving
-- the automation works never moves a number the owner reads as their real list.
CREATE VIEW v_subscriber_counts WITH (security_invoker = true) AS
  SELECT tenant_id,
         status,
         count(*)::bigint AS subscriber_count
    FROM subscribers
   WHERE is_test = false
   GROUP BY tenant_id, status;

-- AC-D1 / AC-B5: "did the broadcast happen, and what came back".
CREATE VIEW v_broadcast_stats WITH (security_invoker = true) AS
  SELECT b.tenant_id,
         b.id AS broadcast_id,
         b.subject,
         b.status,
         b.started_at,
         b.completed_at,
         b.recipient_count,
         count(r.id)                                            AS materialized,
         count(*) FILTER (WHERE r.status = 'queued')            AS queued,
         count(*) FILTER (WHERE r.status IN ('sent','delivered')) AS sent,
         count(*) FILTER (WHERE r.status = 'delivered')         AS delivered,
         count(*) FILTER (WHERE r.status = 'bounced')           AS bounced,
         count(*) FILTER (WHERE r.status = 'complained')        AS complained,
         count(*) FILTER (WHERE r.status = 'skipped')           AS skipped,
         count(*) FILTER (WHERE NOT r.subscriber_is_active)     AS no_longer_active
    FROM broadcasts b
    LEFT JOIN broadcast_recipients r ON r.tenant_id = b.tenant_id AND r.broadcast_id = b.id
   GROUP BY b.tenant_id, b.id;

-- AC-F7: "who has received this file", answered from the share_map rather than from Drive.
CREATE VIEW v_file_recipients WITH (security_invoker = true) AS
  SELECT s.tenant_id,
         s.file_id,
         f.name AS file_name,
         s.recipient_email,
         s.granted_at,
         s.revoked_at,
         c.id    AS copy_id,
         c.state AS copy_state,
         r.trust_basis,
         r.lane_id
    FROM file_shares s
    JOIN files f       ON f.tenant_id = s.tenant_id AND f.id = s.file_id
    JOIN file_copies c ON c.tenant_id = s.tenant_id AND c.id = s.copy_id
    LEFT JOIN file_requests r ON r.tenant_id = s.tenant_id AND r.id = s.file_request_id;

-- AC-D1 + AC-S6: the consent proof surface, one row per subscriber with its evidence.
CREATE VIEW v_consent_proof WITH (security_invoker = true) AS
  SELECT sub.tenant_id,
         sub.id AS subscriber_id,
         sub.email,
         sub.status,
         sub.is_test,
         c.mode,
         c.state AS consent_state,
         c.requested_at,
         c.request_from_address,
         c.request_dmarc,
         c.confirmed_at,
         c.confirmation_dmarc,
         c.retain_until
    FROM subscribers sub
    LEFT JOIN consent_records c
      ON c.tenant_id = sub.tenant_id AND c.subscriber_id = sub.id
     AND c.state = 'confirmed' AND c.revoked_at IS NULL;
