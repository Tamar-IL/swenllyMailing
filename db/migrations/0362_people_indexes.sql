-- 0362_people_indexes.sql — the subscribers area at 50,000 people.
-- Newest first, with a tiebreaker: an import gives thousands of rows one created_at, so the timestamp alone cannot page.
CREATE INDEX subscribers_newest ON subscribers (tenant_id, created_at DESC, id DESC);
-- "Asked for a file" and "no file request since": read per tenant and grouped by address, without the wide rows.
CREATE INDEX file_requests_by_requester ON file_requests (tenant_id, requester_email, created_at DESC) INCLUDE (state, file_id);
CREATE INDEX inbound_messages_by_tenant_sender ON inbound_messages (tenant_id, from_address, received_at DESC) WHERE dmarc = 'pass';
-- The history tab reads the few actions on the whole list out of a log that is mostly per-person rows.
CREATE INDEX audit_log_people_history ON audit_log (tenant_id, id DESC)
  WHERE action IN ('subscribers.exported', 'subscribers.bulk_action', 'subscriber_field.created', 'subscriber_field.renamed', 'subscriber_field.deleted', 'import.fields_updated');
