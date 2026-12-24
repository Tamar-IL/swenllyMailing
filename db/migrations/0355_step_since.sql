-- 0355_step_since.sql — a message added to an automation that has already run greets only people who come after it.
-- Without it, "add a message, switch on again" would mail everyone who joined in the last week. Written from the
-- application's clock, like `automations.activated_at`, which it is compared with.
ALTER TABLE broadcasts ADD COLUMN step_since timestamptz;
UPDATE broadcasts b SET step_since = a.created_at FROM automations a WHERE a.tenant_id = b.tenant_id AND a.id = b.automation_id;
ALTER TABLE broadcasts ADD CONSTRAINT broadcasts_step_since CHECK (automation_id IS NULL OR step_since IS NOT NULL);
