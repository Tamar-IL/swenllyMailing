-- 0470_team_role_values.sql — two smaller roles: a viewer (figures and reports) and a bookkeeper (plan and usage).
-- release: stop-first
-- The release before asks only "owner or not", so it would treat both as an editor and show them every subscriber.
-- On its own, because PostgreSQL refuses to use a value in the transaction that added it.
ALTER TYPE tenant_role ADD VALUE IF NOT EXISTS 'viewer';
ALTER TYPE tenant_role ADD VALUE IF NOT EXISTS 'bookkeeper';
