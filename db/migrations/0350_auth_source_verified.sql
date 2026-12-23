-- 0350_auth_source_verified.sql
--
-- `auth_source = 'verified'`: the sender was checked by US, from the raw email's DKIM signature and
-- the domain's own DNS (`adapters/mailgun/verifySender.ts`), not read from a header or a form field.
-- Additive. Nothing here relaxes a constraint: every CHECK on a DMARC verdict is untouched.
ALTER TYPE auth_source ADD VALUE IF NOT EXISTS 'verified';
