-- 0090_settings_key_alignment.sql — QA-01 (`docs/review/24-qa.md` §1), CRITICAL.
--
-- Before this fix, `PATCH /api/settings` (`domain/dashboard/settings.ts`) wrote the three
-- owner-editable broadcast fields under camelCase jsonb keys (`senderIdentityLine`,
-- `commercialLabel`, `unsubscribeIntro`, `welcomeText`) while the AC-B4/AC-B6 send gate and the
-- real broadcast footer (`domain/tenant/settings.ts`'s `broadcastSettings()`) read a completely
-- disjoint snake_case set (`sender_identification`, `advertising_label`,
-- `unsubscribe_extra_text`). The Settings screen reported success; the send gate refused forever.
-- The code fix (this migration's companion) makes `domain/tenant/settings.ts` the ONE place that
-- names a storage key, on the snake_case side — the side the schema's other jsonb-adjacent
-- columns already use (`has_advertising_label`, `has_sender_identification`, …).
--
-- This migration is the data-side half: any tenant row that was ever PATCHed through the broken
-- endpoint has the useless camelCase keys sitting in `tenants.settings`, silently masking the
-- fact that the canonical snake_case key was never actually set. Forward-fill the canonical key
-- from the legacy one wherever the canonical key is itself absent (never overwrite a value that
-- was set some other way, e.g. `test/helpers/broadcast.ts`'s old raw-SQL fixture), then drop the
-- legacy keys so a stale camelCase value can never again be mistaken for having been migrated.
--
-- Idempotent: a second run is a no-op (the `WHERE` clause only matches rows that still carry one
-- of the four legacy keys).
UPDATE tenants
   SET settings =
         (settings - 'senderIdentityLine' - 'commercialLabel' - 'unsubscribeIntro' - 'welcomeText')
         || jsonb_strip_nulls(jsonb_build_object(
              'sender_identification', COALESCE(settings->>'sender_identification', settings->>'senderIdentityLine'),
              'advertising_label',     COALESCE(settings->'advertising_label',      settings->'commercialLabel'),
              'unsubscribe_extra_text', COALESCE(settings->>'unsubscribe_extra_text', settings->>'unsubscribeIntro'),
              'welcome_text',          COALESCE(settings->>'welcome_text',          settings->>'welcomeText')
            ))
 WHERE settings ?| array['senderIdentityLine', 'commercialLabel', 'unsubscribeIntro', 'welcomeText'];
