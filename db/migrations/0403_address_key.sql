-- 0403_address_key.sql: one person behind many spellings. `a.b+7@gmail.com` and `ab@gmail.com` are one mailbox.
-- release: compatible
-- (New columns the database fills by itself; the release before never names them.)
--
-- Used ONLY to refuse: somebody who said no, left, bounced or complained is not asked again under another spelling. Who a
-- subscriber IS stays the exact address, everywhere. A generated column fills the rows that exist now and cannot be
-- forgotten by any of the places that write these tables; it goes when the address goes.
-- `countedAddress` (domain/forms/limits.ts) says the same in TypeScript; signup-forms.test.ts holds them together.
CREATE FUNCTION address_key(address text) RETURNS text LANGUAGE sql IMMUTABLE STRICT PARALLEL SAFE
RETURN (
  SELECT CASE WHEN x.domain IN ('gmail.com', 'googlemail.com') THEN replace(x.name, '.', '') || '@gmail.com' ELSE x.name || '@' || x.domain END
    FROM (SELECT regexp_replace(lower(substring(address FROM '^(.*)@[^@]*$')), '(.)\+.*$', '\1') AS name, lower(substring(address FROM '@([^@]*)$')) AS domain) x);

ALTER TABLE suppressions            ADD COLUMN address_key text GENERATED ALWAYS AS (address_key(email::text)) STORED;
ALTER TABLE subscribers             ADD COLUMN address_key text GENERATED ALWAYS AS (address_key(email::text)) STORED;
ALTER TABLE signup_form_submissions ADD COLUMN address_key text GENERATED ALWAYS AS (address_key(email::text)) STORED;
CREATE INDEX suppressions_by_key ON suppressions (tenant_id, address_key);
CREATE INDEX subscribers_by_key  ON subscribers (tenant_id, address_key);
DROP INDEX signup_by_email;
CREATE INDEX signup_by_key ON signup_form_submissions (tenant_id, address_key) WHERE address_key IS NOT NULL;
