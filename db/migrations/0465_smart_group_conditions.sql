-- 0465_smart_group_conditions.sql — smart groups with more kinds of condition, and sets of conditions: (A and B) or (C and D).
-- release: stop-first
-- The rules themselves are JSON written by the application: rules from before read as they did, so nothing is rewritten. What
-- the release before cannot do is run a rule saved by this one: it would fail on a kind it does not know.
--
-- The one question no index answered: how many times a mailbox refused for the moment. `delivery_events` holds a row for
-- every message delivered, and those who are asked about are few.
CREATE INDEX delivery_events_soft_bounce ON delivery_events (tenant_id, email, occurred_at DESC) WHERE event_type = 'soft_bounce';
