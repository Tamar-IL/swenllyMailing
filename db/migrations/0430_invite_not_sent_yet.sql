-- 0430_invite_not_sent_yet.sql — a person whose invitation did not leave yet is told apart from a person who was asked.
-- release: compatible
-- Set to the moment the invitation is due when an import adds the person, cleared when the mail service has taken it. Still set
-- after that moment: it did not go out (the import was stopped, or the mail service is late). NULL: asked, or came another way.
ALTER TABLE subscribers ADD COLUMN invite_due_at timestamptz;
CREATE INDEX subscribers_not_invited ON subscribers (tenant_id, import_batch_id, invite_due_at) WHERE invite_due_at IS NOT NULL;
