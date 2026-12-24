-- 0390_user_ui_language.sql — the language a person reads the screens in (design 27 §1).
--
-- NULL = never chosen: Hebrew. It is about the screens only; what readers receive never comes from it.
-- Written by the system role for the signed-in person alone (domain/auth/uiLang.ts); the tenant role has no grant on it.
ALTER TABLE users ADD COLUMN ui_lang text CHECK (ui_lang IN ('he', 'en'));
