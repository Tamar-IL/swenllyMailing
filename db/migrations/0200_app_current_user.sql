-- 0200_app_current_user.sql — RT4-05 (AI Red Team pass 4, MEDIUM, fix round 7B): the acting-user
-- GUC `tenant_members`' owner-only `WITH CHECK` needs.
--
-- `app_current_tenant()` (migration 0001) answers "which tenant is this transaction scoped to",
-- set by `withTenant()` on every request via `SET LOCAL app.tenant_id`. There has never been a
-- matching "which USER is acting" answer — every RLS policy in this schema authorizes by TENANT
-- membership alone, which is exactly the gap RT4-05 found: `tenant_members`' own `WITH CHECK`
-- constrained `tenant_id` and said nothing about `user_id`, so the tenant-bound role could insert
-- `(my_tenant, <any uuid on the platform>, 'member')` and then read that account through the new
-- `users` policy that trusts the membership row as evidence.
--
-- SAME SHAPE as `app_current_tenant()`, additively: a brand-new function, a brand-new GUC
-- (`app.user_id`), nothing about the existing tenant GUC or its call sites changes. `db/pool.ts`'s
-- `withTenant()` grows an OPTIONAL third parameter that sets this one when the caller has an
-- acting user to name (`http/kernel.ts`'s one request-dispatch call site, from the resolved
-- session's `principal.user.id`) — every other of the ~59 existing `withTenant(id, fn)` call
-- sites (provisioning, scheduled sweeps, tests with no session in play) keeps compiling and
-- running unchanged, and `app_current_user()` simply returns NULL for them, exactly like
-- `app_current_tenant()` already returns NULL for a transaction that never called `withTenant` at
-- all (see that function's own comment: "NULL when unset => no rows", not an error).
CREATE OR REPLACE FUNCTION app_current_user() RETURNS uuid
  LANGUAGE sql STABLE PARALLEL SAFE
  AS $$ SELECT nullif(current_setting('app.user_id', true), '')::uuid $$;

COMMENT ON FUNCTION app_current_user() IS
  'Acting user of the current transaction, from SET LOCAL app.user_id (0200/RT4-05). NULL when '
  'unset — the same "no signal => the row is invisible, never a foreign one" shape '
  'app_current_tenant() already has.';
