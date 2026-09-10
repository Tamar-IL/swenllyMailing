-- =============================================================================================
-- db/policies/rls.sql — EVERY enable, force, policy and grant, in one reviewable file.
--
-- Applied by scripts/migrate.ts AFTER the numbered migrations, on every run, idempotently.
-- Convention (architecture §8): a new tenant-scoped table is added to the classification below in
-- the SAME commit as its migration. apps/api/test/arch/rls.test.ts fails the build if it isn't.
--
-- THE THREE CLASSES
--
--   TENANT      tenant_id NOT NULL. RLS enabled + FORCED. One policy, for swenlly_app only.
--               swenlly_system holds NO GRANT AT ALL on these tables — the pre-tenant-resolution
--               code path is structurally incapable of a cross-tenant read, not merely policed
--               into one (architecture §5).
--
--   DUAL        tenant_id nullable/pre-resolution. RLS enabled + FORCED, with TWO policies:
--               tenant_isolation (swenlly_app) and system_access (swenlly_system). These are the
--               only tables swenlly_system can touch, and `system_access` is the machine-readable
--               marker the arch test uses to tell the two classes apart.
--
--   GLOBAL      no tenant_id at all (auth, nonces, counters, storage accounts). No RLS to apply;
--               isolation here is by GRANT and by the fact that they carry no tenant data. `users`
--               is the one exception (fix round 7A): it stays GLOBAL for the tenant_id-driven loop
--               below (it has no such column), but carries its OWN read-only, NOT FORCED policy
--               for swenlly_app — scoped by `tenant_members` membership rather than `tenant_id` —
--               so the dashboard can resolve a releasing operator's name without granting a
--               cross-tenant read of the whole table. See that policy's own comment.
--
-- swenlly_owner gets no policy anywhere. FORCE ROW LEVEL SECURITY applies to the owner too, so
-- the migration role cannot read tenant rows either. That is deliberate: it means the RLS soak
-- test cannot pass by accident, and a support script has to choose a tenant like everyone else.
-- =============================================================================================

-- Nothing is granted to PUBLIC, ever.
REVOKE ALL ON ALL TABLES    IN SCHEMA public FROM PUBLIC;
REVOKE ALL ON ALL SEQUENCES IN SCHEMA public FROM PUBLIC;
REVOKE ALL ON ALL FUNCTIONS IN SCHEMA public FROM PUBLIC;

-- app_current_tenant() is called from inside every policy, and a policy expression is evaluated
-- with the INVOKER's privileges — so without this grant every tenant query dies with
-- "permission denied for function app_current_tenant". The trigger functions are granted for the
-- same reason (a BEFORE trigger fires as the invoking role).
GRANT EXECUTE ON FUNCTION app_current_tenant()                  TO swenlly_app, swenlly_system;
GRANT EXECUTE ON FUNCTION set_updated_at()                      TO swenlly_app, swenlly_system;
GRANT EXECUTE ON FUNCTION forbid_update_delete()                TO swenlly_app, swenlly_system;
GRANT EXECUTE ON FUNCTION tenants_guard_consent_mode()          TO swenlly_app, swenlly_system;
GRANT EXECUTE ON FUNCTION subscribers_guard_status()            TO swenlly_app, swenlly_system;
GRANT EXECUTE ON FUNCTION broadcast_recipients_guard_insert()   TO swenlly_app, swenlly_system;
GRANT EXECUTE ON FUNCTION broadcast_recipients_guard_send()     TO swenlly_app, swenlly_system;

-- Retention (0009). The tenant-scoped purges run inside withTenant(), so RLS bounds each call to
-- one tenant; the system-scoped ones run on the system pool, which cannot reach a tenant table.
-- 0140 (One Clock, CLAUDE.md §3): every sweep below now takes a trailing `p_now timestamptz
-- DEFAULT now()`, exactly like `purge_expired_webhook_nonces` already did for RT-08 — the grant
-- covers the REAL signature; a bare zero/original-arity call still resolves via the default.
GRANT EXECUTE ON FUNCTION purge_expired_pending_subscribers(timestamptz)   TO swenlly_app;
GRANT EXECUTE ON FUNCTION purge_expired_consent_records(timestamptz)       TO swenlly_app;
-- 0040 (E4). Tenant-scoped for the same reason the consent purge is: it joins consent_records.
GRANT EXECUTE ON FUNCTION purge_expired_outbound_sends(interval, timestamptz) TO swenlly_app;
GRANT EXECUTE ON FUNCTION purge_expired_raw_inbound(timestamptz)           TO swenlly_system;
-- RT-08: the function now takes (p_now, p_retention_seconds), both defaulted — grant covers the
-- real signature; a bare `purge_expired_webhook_nonces()` call still resolves via the defaults.
GRANT EXECUTE ON FUNCTION purge_expired_webhook_nonces(timestamptz, integer) TO swenlly_system;
GRANT EXECUTE ON FUNCTION purge_old_rate_counters(interval)     TO swenlly_system;
-- 0122/0140: jobs is DUAL-class (tenant_id nullable, swenlly_system sees every tenant's rows),
-- which is exactly what a cross-tenant sweep of the queue table needs. `p_now` (0140): see above.
GRANT EXECUTE ON FUNCTION purge_expired_jobs(interval, bigint, timestamptz)  TO swenlly_system;

DO $rls$
DECLARE
  -- ---- TENANT class: app-only, swenlly_system gets nothing -----------------------------------
  tenant_tables text[] := ARRAY[
    'subscribers', 'consent_records', 'suppressions',
    'files', 'file_request_tokens', 'requester_allowlist', 'file_requests',
    'public_links', 'file_copies', 'file_shares', 'copy_intents',
    'broadcasts', 'broadcast_recipients', 'delivery_events',
    -- 0031: the reply-to verification challenge. Tenant class, not dual: it is created by a
    -- signed-in owner inside withTenant(), never by the pre-resolution ingest path.
    'contact_verifications',
    -- 0150 (nice-to-have 4b): sendClarificationOnce's rowcount-guarded "once, ever" marker.
    -- Tenant class: written only from the dispatch stage, inside withTenant().
    'subscribe_clarification_sent'
  ];
  -- ---- DUAL class: app sees its tenant, system sees everything --------------------------------
  dual_tables text[] := ARRAY[
    'inbound_messages', 'inbound_quarantine', 'anomalies', 'audit_log', 'jobs', 'tenant_members',
    -- 0010: the outbound send log. DUAL for the same reason as inbound_messages — a Brevo
    -- delivery event arrives with an address and a provider message id and no tenant, and every
    -- table that could name the tenant (broadcast_recipients, subscribers, delivery_events) is
    -- TENANT class. Resolution has to happen somewhere the system role can read.
    'outbound_sends'
  ];
  t text;
BEGIN
  FOREACH t IN ARRAY tenant_tables || dual_tables LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('ALTER TABLE %I FORCE  ROW LEVEL SECURITY', t);

    EXECUTE format('DROP POLICY IF EXISTS tenant_isolation ON %I', t);
    EXECUTE format($f$
      CREATE POLICY tenant_isolation ON %I
        AS PERMISSIVE FOR ALL TO swenlly_app
        USING      (tenant_id = app_current_tenant())
        WITH CHECK (tenant_id = app_current_tenant())
    $f$, t);
  END LOOP;

  FOREACH t IN ARRAY dual_tables LOOP
    -- The marker policy. Its NAME is the contract the arch test reads: a table carrying
    -- `system_access` is declared dual-scope and may hold swenlly_system grants; every other
    -- tenant_id-bearing table must hold none.
    EXECUTE format('DROP POLICY IF EXISTS system_access ON %I', t);
    EXECUTE format($f$
      CREATE POLICY system_access ON %I
        AS PERMISSIVE FOR ALL TO swenlly_system
        USING (true) WITH CHECK (true)
    $f$, t);
  END LOOP;

  -- Defensive, not decorative: assert the critical property rather than relying on never having
  -- typed a GRANT. If someone granted swenlly_system access to a tenant table, this takes it back.
  FOREACH t IN ARRAY tenant_tables LOOP
    EXECUTE format('REVOKE ALL ON TABLE %I FROM swenlly_system', t);
  END LOOP;
END
$rls$;

-- ---------------------------------------------------------------------------------------------
-- tenants — special case: the scoping column is `id`, not `tenant_id`.
-- ---------------------------------------------------------------------------------------------
ALTER TABLE tenants ENABLE ROW LEVEL SECURITY;
ALTER TABLE tenants FORCE  ROW LEVEL SECURITY;
DROP POLICY IF EXISTS tenant_self ON tenants;
CREATE POLICY tenant_self ON tenants
  AS PERMISSIVE FOR ALL TO swenlly_app
  USING      (id = app_current_tenant())
  WITH CHECK (id = app_current_tenant());
DROP POLICY IF EXISTS system_access ON tenants;
CREATE POLICY system_access ON tenants
  AS PERMISSIVE FOR ALL TO swenlly_system
  USING (true) WITH CHECK (true);

-- ---------------------------------------------------------------------------------------------
-- users — special case, added for the release-UI gap list item 2 (fix round 7A): a `released_by`/
-- `released_by_user_id` handed to the dashboard as a bare uuid is not a name a client can render,
-- but `users` carries no `tenant_id` (§7.1 — the tenant link is `tenant_members`), so it never
-- entered the tenant_id-driven loop above and `swenlly_app` held NO GRANT on it at all — every
-- dashboard join that would resolve a releasing operator's name was, until this, a hard "permission
-- denied", which is exactly why `ConsentProof`/`QuarantineRow`/`ApprovalRow` carried only the bare
-- id. Letting swenlly_app read `users` UNCONDITIONALLY would resolve ANY account platform-wide —
-- including one that belongs to a tenant the caller has never heard of — so this is scoped by
-- CURRENT TENANT MEMBERSHIP instead of by `tenant_id` (there is none): a row is visible only when
-- its `id` is a member of `app_current_tenant()`, via `tenant_members` (itself DUAL-scope,
-- RLS'd, and already granted to swenlly_app above) — the same AC-D2 "a foreign tenant's row is
-- simply not found" property every other join in this file relies on, applied to an id that could
-- otherwise reach across the whole users table.
--
-- Deliberately NOT forced. `FORCE ROW LEVEL SECURITY` would also gate `swenlly_owner`, and
-- `scripts/perf-seed.ts` inserts users directly as the table owner for local seeding — a script
-- with no production analogue and no reason to route through a tenant. `ENABLE` alone already
-- closes the gap that matters here (a NON-owner role, swenlly_app, resolving a cross-tenant
-- account); the owner's existing blanket access — unconditional before this table had any RLS at
-- all — is unchanged. `swenlly_system` needs its own explicit policy for the same reason every
-- other DUAL table does: once RLS is enabled, a role with no matching policy sees nothing, and
-- auth (`domain/auth/identity.ts`) runs on swenlly_system before a tenant is ever known.
-- ---------------------------------------------------------------------------------------------
ALTER TABLE users ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS system_access ON users;
CREATE POLICY system_access ON users
  AS PERMISSIVE FOR ALL TO swenlly_system
  USING (true) WITH CHECK (true);
DROP POLICY IF EXISTS tenant_member_read ON users;
CREATE POLICY tenant_member_read ON users
  AS PERMISSIVE FOR SELECT TO swenlly_app
  USING (id IN (SELECT user_id FROM tenant_members WHERE tenant_id = app_current_tenant()));

-- =============================================================================================
-- GRANTS — written out per table so a reviewer can read the blast radius of each role.
-- =============================================================================================

-- ---- swenlly_app: the tenant-bound role. Every statement runs inside withTenant(). ------------
GRANT SELECT, UPDATE                         ON tenants              TO swenlly_app;
GRANT SELECT                                 ON storage_accounts     TO swenlly_app;
GRANT SELECT, INSERT, DELETE                 ON tenant_members       TO swenlly_app;
GRANT SELECT, INSERT, UPDATE, DELETE         ON subscribers          TO swenlly_app;
GRANT SELECT, INSERT, UPDATE, DELETE         ON consent_records      TO swenlly_app;
GRANT SELECT, INSERT, UPDATE, DELETE         ON suppressions         TO swenlly_app;
GRANT SELECT, INSERT, UPDATE, DELETE         ON files                TO swenlly_app;
GRANT SELECT, INSERT, UPDATE, DELETE         ON file_request_tokens  TO swenlly_app;
GRANT SELECT, INSERT, UPDATE, DELETE         ON requester_allowlist  TO swenlly_app;
GRANT SELECT, INSERT, UPDATE                 ON file_requests        TO swenlly_app;
GRANT SELECT, INSERT, UPDATE                 ON public_links         TO swenlly_app;
GRANT SELECT, INSERT, UPDATE                 ON file_copies          TO swenlly_app;
GRANT SELECT, INSERT, UPDATE, DELETE         ON file_shares          TO swenlly_app;
GRANT SELECT, INSERT, UPDATE                 ON copy_intents         TO swenlly_app;
GRANT SELECT, INSERT, UPDATE, DELETE         ON broadcasts           TO swenlly_app;
GRANT SELECT, INSERT, UPDATE, DELETE         ON broadcast_recipients TO swenlly_app;
GRANT SELECT, INSERT                         ON delivery_events      TO swenlly_app;
GRANT SELECT, INSERT, UPDATE, DELETE         ON contact_verifications TO swenlly_app;
-- 0150 (nice-to-have 4b): the rowcount-guarded "once, ever" marker, written from the dispatch
-- stage inside withTenant() — no UPDATE/DELETE needed, it is never revised once inserted.
GRANT SELECT, INSERT                         ON subscribe_clarification_sent TO swenlly_app;
GRANT SELECT                                 ON inbound_messages     TO swenlly_app;
-- 0110 (S-3): UPDATE lets the dashboard's quarantine-release/-dismiss actions mark a disposition
-- on the tenant's own row (`released_at`/`dismissed_at` + actor) inside withTenant() — the
-- tenant_isolation policy above is what still keeps that scoped to the caller's own tenant.
GRANT SELECT, UPDATE                         ON inbound_quarantine   TO swenlly_app;
GRANT SELECT, UPDATE                         ON anomalies            TO swenlly_app;
GRANT SELECT, INSERT, UPDATE                 ON jobs                 TO swenlly_app;
-- audit_log is append-only for everyone: no UPDATE, no DELETE, by GRANT and by trigger (AC-F7).
GRANT SELECT, INSERT                         ON audit_log            TO swenlly_app;
-- The send log is evidence too. UPDATE is refused by GRANT and by trigger (0010), so a recorded
-- send can never be ALTERED. DELETE is granted for exactly one caller — the E4 retention sweep,
-- which runs as swenlly_app inside withTenant() because it has to join `consent_records`, a
-- TENANT-class table (0040) — and 0040's `outbound_sends_no_delete` trigger refuses every delete
-- that has not declared itself that sweep. swenlly_system gets no DELETE at all.
GRANT SELECT, INSERT, DELETE                 ON outbound_sends       TO swenlly_app;

-- Dashboard read paths (AC-D1). security_invoker = true, so RLS still applies underneath.
GRANT SELECT ON v_subscriber_counts, v_broadcast_stats, v_file_recipients, v_consent_proof
  TO swenlly_app;
-- users — COLUMN-level, and read-only: never the hash, the lockout counters or the session-
-- adjacent timestamps, which are not this feature's business (`tenant_member_read` above is what
-- scopes WHICH rows; this is what limits WHICH columns of the rows it does allow).
GRANT SELECT (id, display_name, email) ON users TO swenlly_app;

-- ---- swenlly_system: pre-tenant-resolution ingest, the queue, and dashboard auth. -------------
-- The list below IS the blast radius of a bug in the pre-resolution path. Note what is absent:
-- subscribers, consent_records, suppressions, files, file_*, broadcasts, delivery_events.
-- Tenant and storage-account provisioning are PLATFORM operations, not tenant ones: swenlly_app
-- can never create a tenant (its WITH CHECK would have to already know the new id) and
-- swenlly_owner has no policy on any table, by design. So the platform role owns provisioning.
-- ADV4's "surviving a suspension is insert a row and re-provision" is exactly this grant.
GRANT SELECT, INSERT, UPDATE                 ON tenants              TO swenlly_system;
GRANT SELECT, INSERT, UPDATE                 ON storage_accounts     TO swenlly_system;
GRANT SELECT                                 ON tenant_members       TO swenlly_system;
GRANT SELECT, INSERT, UPDATE, DELETE         ON inbound_messages     TO swenlly_system;
GRANT SELECT, INSERT, UPDATE, DELETE         ON inbound_quarantine   TO swenlly_system;
GRANT SELECT, INSERT, UPDATE, DELETE         ON webhook_nonces       TO swenlly_system;
GRANT SELECT, INSERT, UPDATE, DELETE         ON rate_counters        TO swenlly_system;
GRANT SELECT, INSERT, UPDATE, DELETE         ON anomalies            TO swenlly_system;
GRANT SELECT, INSERT, UPDATE, DELETE         ON jobs                 TO swenlly_system;
GRANT SELECT, INSERT                         ON audit_log            TO swenlly_system;
-- Read: resolve a delivery event to its tenant. Insert: system/transactional mail is sent by
-- the send_mail handler, which runs pre-tenant on the system pool (0010).
GRANT SELECT, INSERT                         ON outbound_sends       TO swenlly_system;
-- Auth is pre-tenant by construction: a session cookie is resolved to a user before any tenant
-- is known. These tables carry no tenant data (§7.1) — the tenant link is tenant_members.
GRANT SELECT, INSERT, UPDATE, DELETE         ON users                TO swenlly_system;
GRANT SELECT, INSERT, UPDATE, DELETE         ON sessions             TO swenlly_system;
GRANT SELECT, INSERT, UPDATE, DELETE         ON password_reset_codes TO swenlly_system;
