-- 0214_tenants_file_storage.sql — the lane-resolution policy switch (architecture §3.1).
--
-- A COLUMN, not a `tenants.settings` jsonb key: it is read on every private-share delivery, the
-- same way the existing `lane_*_enabled` kill switches are, and `domain/tenant/settings.ts`'s own
-- header is explicit that `settings` holds free-form OWNER COPY, never policy. Default 'central'
-- keeps zero-setup onboarding (FD-1) — a tenant who never opens Settings → "חיבור Google Drive"
-- sees no behavioural change anywhere.

CREATE TYPE file_storage_mode AS ENUM ('central', 'customer_drive');
ALTER TABLE tenants ADD COLUMN file_storage file_storage_mode NOT NULL DEFAULT 'central';

COMMENT ON COLUMN tenants.file_storage IS
  'Which storage_accounts row the private-share lane prefers. ''customer_drive'' still falls back '
  'to the central account when the tenant''s own connection is unavailable (§3.1/§3.4) — this is a '
  'PREFERENCE, not a hard requirement.';
