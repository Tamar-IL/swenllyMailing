-- 0170_tenants_mail_domain.sql — N-6 (critic final pass, `docs/review/29-critic-final.md`):
-- `create-tenant.ts` will provision a route for the wrong domain and say "done".
--
-- `domain/tenant/provision.ts#provisionTenant` builds a tenant's whole address space
-- (`cust-<slug>@<platformMailDomain>`, and the Mailgun route pattern that makes it real) from
-- WHATEVER `platformMailDomain` the calling process's config resolved to — nothing durable ever
-- recorded which domain an EARLIER tenant in this same database was provisioned under. The critic
-- reproduced exactly this: running the CLI in a shell missing `PLATFORM_MAIL_DOMAIN` silently
-- fell back to the schema default, provisioning `cust-critshop@mg.swenlly.com` against a database
-- whose existing tenant used `mg.swenlly.test` — no warning, a cheerful "inbound route
-- provisioned:" line, and (against a live Mailgun account) a real route on the wrong domain,
-- forwarding to the wrong URL.
--
-- THE FIX (this migration is half of it; the other half is `assertMailDomainConsistency` in
-- `domain/tenant/provision.ts`, called BEFORE any row is written): persist the domain each tenant
-- was actually provisioned under, so a later provisioning attempt in the same database can be
-- checked against it instead of trusting whatever the CURRENT shell's environment happens to
-- resolve to.
--
-- NULLABLE, not backfilled: a tenant provisioned before this migration recorded no domain
-- anywhere, and there is no honest value to invent for it — retroactively guessing would produce
-- exactly the false confidence this fix exists to remove. `assertMailDomainConsistency` treats a
-- NULL row as "unknown, not evidence of anything" and skips it, the same way every other
-- "protect data we do not have yet" migration in this tree (0090, 0100) treats a pre-existing
-- NULL/default as silence rather than a false signal.

ALTER TABLE tenants ADD COLUMN mail_domain citext;

COMMENT ON COLUMN tenants.mail_domain IS
  'The platformMailDomain this tenant''s address space and Mailgun route were provisioned under '
  '(N-6, docs/review/29-critic-final.md). NULL for a tenant provisioned before this column '
  'existed — treated as unknown, never as a mismatch, by provision.ts#assertMailDomainConsistency.';
