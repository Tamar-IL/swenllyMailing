-- 0344_setup_preferences.sql — FT-2 Phase 4 (docs/design/20-ft2-architecture.md §5): `last_mode`, the owner's last chosen setup
-- mode, deferred from Phase 3 because it needs "assistant effectively enabled" (§6.8).
--
-- A row exists only once the owner has chosen; no row means "never chosen", and the application then defaults to 'assistant'.
-- That default and the "not effectively enabled -> manual" rule are applied when READING (domain/setup/service.ts), never stored:
-- a stored 'assistant' stays the owner's wish while the assistant is switched off, and takes effect again when it is back on.
-- ONE CLOCK: `updated_at` has no default; the application writes it from the injected clock.
-- Named `setup_preferences`, not the original design's `setup_progress`: progress is derived (0330), only the preference is stored.
CREATE TYPE setup_mode AS ENUM ('assistant', 'manual');

CREATE TABLE setup_preferences (
  tenant_id           uuid PRIMARY KEY REFERENCES tenants (id) ON DELETE CASCADE,
  last_mode           setup_mode NOT NULL,
  updated_at          timestamptz NOT NULL,
  updated_by_user_id  uuid REFERENCES users (id)
);
