-- 0031_contact_verification.sql — the emailed code that gates a reply-to address change.
--
-- UX §2.9A: `כתובת לתשובות` ("replies from your recipients arrive here") "requires an emailed
-- verification code before it takes effect". That address is `tenants.owner_email`, and it is
-- load-bearing in three places — the broadcast `Reply-To` (F1), the owner identity block in every
-- transactional mail (UX §4.0 r6), and the D12/B5 rule that makes a message from the owner's own
-- address a SELF-TEST rather than a real subscriber. An unverified change to it would silently
-- point every reply at a mailbox nobody proved they own.
--
-- So the change is two-phase: the dashboard stores the PROPOSED address plus a hashed 6-digit
-- code here, mails the code to the proposed address, and only a correct code moves
-- `tenants.owner_email`. A typo therefore cannot break replies — it can only fail to verify.
--
-- Shape follows `password_reset_codes` (0003) deliberately: same hashing, same attempt counter,
-- same short expiry, so there is one code-verification pattern in the codebase rather than two.
--
-- CLASS: TENANT (tenant_id NOT NULL). RLS + FORCE + tenant_isolation come from db/policies/rls.sql,
-- which this migration's companion edit adds it to, in the same commit (architecture §8).
-- swenlly_system gets NO grant: the reply-to change is a tenant action taken by a signed-in
-- owner, never part of the pre-resolution ingest path.

CREATE TYPE contact_verification_purpose AS ENUM ('reply_to');

CREATE TABLE contact_verifications (
  id           uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id    uuid NOT NULL REFERENCES tenants (id) ON DELETE CASCADE,
  purpose      contact_verification_purpose NOT NULL DEFAULT 'reply_to',
  -- The address being PROVEN. Never copied to tenants.owner_email until a code verifies.
  proposed_value citext NOT NULL,
  code_hash    char(64) NOT NULL CHECK (code_hash ~ '^[0-9a-f]{64}$'),
  attempts     integer NOT NULL DEFAULT 0 CHECK (attempts >= 0),
  requested_by uuid REFERENCES users (id),
  expires_at   timestamptz NOT NULL,
  used_at      timestamptz,
  created_at   timestamptz NOT NULL DEFAULT now()
);

-- One live challenge per (tenant, purpose): requesting a new code replaces the old one rather
-- than accumulating a pile of simultaneously-valid codes, which is how a code store turns into a
-- guessing surface.
CREATE UNIQUE INDEX contact_verifications_live ON contact_verifications (tenant_id, purpose)
  WHERE used_at IS NULL;
CREATE INDEX contact_verifications_expiry ON contact_verifications (expires_at);

COMMENT ON TABLE contact_verifications IS
  'UX §2.9A: proves the owner controls a reply-to address before tenants.owner_email moves to it.';
