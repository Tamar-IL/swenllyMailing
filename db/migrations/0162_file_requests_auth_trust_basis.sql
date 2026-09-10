-- 0162_file_requests_auth_trust_basis.sql — fix round 6A, RT3-02 (HIGH), second table
-- (`docs/review/28-red-team-pass3.md`, RT3-08's file-path case).
--
-- THE SAME LAUNDERING, IN A SECOND TABLE. `file_requests.dmarc_result` carries a CHECK
-- (`dmarc_result = 'pass'`) whose own migration comment (0006) reads "a file request that was not
-- DMARC-verified cannot be recorded at all... a quarantined message never reaches this table" —
-- true for the ordinary pipeline, false for a release: `release.ts`'s forced `pass` reached this
-- table exactly like it reached `consent_records`, with no operator-release marker beside it.
--
-- Column name deliberately NOT `trust_basis` — that name is already taken on this table by the
-- `requester_trust` enum (`allowlist`/`subscriber`/`confirmed`/`policy_allow`/`unknown`), which
-- answers a DIFFERENT question (who may receive the file, A3's ladder). `auth_trust_basis` answers
-- "how was the auth/DMARC evidence on this row established" — the SAME question
-- `consent_records.trust_basis` (0161) answers for subscribe/confirm, deliberately named
-- differently here to avoid two unrelated meanings sharing one column name on one table.
CREATE TYPE file_auth_trust_basis AS ENUM ('dmarc_verified', 'operator_release');

ALTER TABLE file_requests
  ADD COLUMN auth_trust_basis     file_auth_trust_basis NOT NULL DEFAULT 'dmarc_verified',
  ADD COLUMN released_by_user_id  uuid REFERENCES users (id),
  ADD COLUMN released_at          timestamptz,
  ADD CONSTRAINT file_requests_operator_release_has_actor CHECK (
    auth_trust_basis <> 'operator_release'
    OR (released_by_user_id IS NOT NULL AND released_at IS NOT NULL)
  );

-- Widen the evidence CHECK the same way as consent_records (0161): `operator_release` is its own
-- accepted kind, never satisfied by rewriting `dmarc_result` itself. The ordinary path is
-- unaffected — `dmarc_result = 'pass'` is still required whenever `auth_trust_basis` stayed at its
-- default. The original CHECK is an unnamed, column-level one (0006), so its system-generated name
-- is looked up rather than hard-coded.
DO $$
DECLARE
  original_check text;
BEGIN
  SELECT con.conname INTO original_check
    FROM pg_constraint con
    JOIN pg_class rel ON rel.oid = con.conrelid
   WHERE rel.relname = 'file_requests' AND con.contype = 'c'
     AND pg_get_constraintdef(con.oid) = 'CHECK ((dmarc_result = ''pass''::auth_verdict))';
  IF original_check IS NULL THEN
    RAISE EXCEPTION 'file_requests: could not find the original dmarc_result CHECK to replace';
  END IF;
  EXECUTE format('ALTER TABLE file_requests DROP CONSTRAINT %I', original_check);
END $$;

ALTER TABLE file_requests ADD CONSTRAINT file_requests_dmarc_result_check CHECK (
  dmarc_result = 'pass' OR auth_trust_basis = 'operator_release'
);
