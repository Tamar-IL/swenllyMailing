-- 0215_v_file_recipients_storage_kind.sql — architecture §3.3 item 2: "AC-F7's question ... grows
-- a fourth column: from which store". `v_file_recipients` and the dashboard show the KIND
-- ('customer_drive' | every other storage_account_kind, mapped to 'central' in the domain layer),
-- never the raw Drive object id (ADV4's naming rule — ids stay behind (storage_account_id,
-- external_id), which this view already omits).

CREATE OR REPLACE VIEW v_file_recipients WITH (security_invoker = true) AS
  SELECT s.tenant_id,
         s.file_id,
         f.name AS file_name,
         s.recipient_email,
         s.granted_at,
         s.revoked_at,
         c.id    AS copy_id,
         c.state AS copy_state,
         r.trust_basis,
         r.lane_id,
         sa.kind::text AS storage_kind
    FROM file_shares s
    JOIN files f       ON f.tenant_id = s.tenant_id AND f.id = s.file_id
    JOIN file_copies c ON c.tenant_id = s.tenant_id AND c.id = s.copy_id
    LEFT JOIN file_requests r ON r.tenant_id = s.tenant_id AND r.id = s.file_request_id
    LEFT JOIN storage_accounts sa ON sa.id = c.storage_account_id;
