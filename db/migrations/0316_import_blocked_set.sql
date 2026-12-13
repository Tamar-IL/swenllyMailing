-- 0316_import_blocked_set.sql — FT-2 Phase 1a: classification needs WHICH addresses are on the
-- platform block list, not just whether any is. Same SECURITY DEFINER shape and the same rule as
-- 0312: the caller hands in HMACs (never an address) and learns only membership of what it asked
-- about; the table itself still has no grant to any runtime role.
CREATE FUNCTION import_blocked_hmacs(p_email_hmacs bytea[])
  RETURNS SETOF bytea LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, public AS $$
  SELECT email_hmac FROM import_invite_blocklist WHERE email_hmac = ANY (p_email_hmacs)
$$;
REVOKE ALL ON FUNCTION import_blocked_hmacs(bytea[]) FROM PUBLIC;
