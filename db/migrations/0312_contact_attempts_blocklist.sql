-- 0312_contact_attempts_blocklist.sql — FT-2 Phase 1a (docs/design/20-ft2-architecture.md §2.7, §2.9).
--
-- contact_attempts: the HMAC TOMBSTONE of "we have already invited this address" (§2.7). Why it
-- exists: AC-S5 purges unconfirmed PENDING rows after 7 days; without a tombstone a re-import would
-- re-invite the same people every week. Written when the invite is SCHEDULED (not when sent), so a
-- re-import during a multi-day wave is already excluded. Keyed HMAC, never plaintext; `key_id`
-- names the key it was written under (lib/contactHmac.ts: lookups try every live key).
CREATE TABLE contact_attempts (
  tenant_id         uuid NOT NULL REFERENCES tenants (id) ON DELETE CASCADE,
  email_hmac        bytea NOT NULL CHECK (octet_length(email_hmac) = 32),
  key_id            text NOT NULL CHECK (btrim(key_id) <> ''),
  first_invited_at  timestamptz NOT NULL,
  source            text NOT NULL CHECK (source IN ('import', 'manual_one')),
  import_batch_id   uuid,
  retain_until      timestamptz NOT NULL,                 -- 24 months, from the injected clock
  PRIMARY KEY (tenant_id, email_hmac),
  FOREIGN KEY (tenant_id, import_batch_id) REFERENCES import_batches (tenant_id, id)
);
CREATE INDEX contact_attempts_retention ON contact_attempts (retain_until);

-- The retention sweep (One clock: `p_now` is the SAME injected clock `retain_until` was written from).
CREATE FUNCTION purge_expired_contact_attempts(p_now timestamptz DEFAULT now())
  RETURNS integer LANGUAGE plpgsql AS $$
DECLARE n integer;
BEGIN
  DELETE FROM contact_attempts WHERE retain_until < p_now;
  GET DIAGNOSTICS n = ROW_COUNT;
  RETURN n;
END
$$;

-- import_invite_blocklist: GLOBAL (no tenant id, no plaintext). An address that answered
-- "לא ביקשתי" to ANY tenant's import invitation (§2.9). Kept indefinitely: it is an objection and
-- holds no plaintext; dropping it would re-enable first contact.
--
-- No role has any grant on the table. It is reachable ONLY through the two SECURITY DEFINER
-- functions below, executable only by swenlly_app (rls.sql): a tenant role must not read other
-- tenants' objections, only ask "is THIS address blocked?" about an address it already holds.
-- The HMACs are computed by the application (the keys live in its config, never in the database),
-- so the functions take HMAC values, not plaintext addresses.
CREATE TABLE import_invite_blocklist (
  email_hmac  bytea PRIMARY KEY CHECK (octet_length(email_hmac) = 32),
  key_id      text NOT NULL CHECK (btrim(key_id) <> ''),
  created_at  timestamptz NOT NULL
);

CREATE FUNCTION record_import_objection(p_email_hmac bytea, p_key_id text, p_at timestamptz)
  RETURNS boolean LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public AS $$
DECLARE n integer;
BEGIN
  INSERT INTO import_invite_blocklist (email_hmac, key_id, created_at)
  VALUES (p_email_hmac, p_key_id, p_at) ON CONFLICT (email_hmac) DO NOTHING;
  GET DIAGNOSTICS n = ROW_COUNT;
  RETURN n > 0;
END
$$;

CREATE FUNCTION is_import_blocked(p_email_hmacs bytea[])
  RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, public AS $$
  SELECT EXISTS (SELECT 1 FROM import_invite_blocklist WHERE email_hmac = ANY (p_email_hmacs))
$$;

-- Boot check support (lib/contactHmac.ts): which key ids are still referenced by a live row.
CREATE FUNCTION import_hmac_key_ids_in_use(p_now timestamptz)
  RETURNS TABLE (key_id text) LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, public AS $$
  SELECT DISTINCT key_id FROM contact_attempts WHERE retain_until >= p_now
  UNION
  SELECT DISTINCT key_id FROM import_invite_blocklist
$$;

REVOKE ALL ON FUNCTION record_import_objection(bytea, text, timestamptz) FROM PUBLIC;
REVOKE ALL ON FUNCTION is_import_blocked(bytea[]) FROM PUBLIC;
REVOKE ALL ON FUNCTION import_hmac_key_ids_in_use(timestamptz) FROM PUBLIC;
