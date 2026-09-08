-- 0060_reserved_tenant_slugs.sql — RT-02 (AI Red Team, Step 4 gate, CRITICAL-adjacent HIGH).
--
-- `docs/review/22-red-team.md` RT-02: `tenants_slug_check` (0002) reserves no intent word, so a
-- tenant registered as e.g. `subscribe` (the whole word) sits directly in the intent namespace
-- `resolveAddress.ts` resolves against — reachable even though the PARSER fix in that file (bare
-- ranked above dash, and same-tier ambiguity dropped+audited) is the control that actually closes
-- the cross-tenant hijack RT-02 demonstrated. This migration is the artifact that cannot be
-- un-written: it makes the narrowest, unambiguously-bad slugs impossible to register at all,
-- independent of whatever the parser does with them.
--
-- WHAT THIS DOES NOT DO, and why — read before "fixing" this to match RT-02's finding literally.
-- The red team's suggested migration text forbids "slugs ending in -subscribe" outright. That
-- would also forbid the exact slug RT-02's OWN regression test provisions on purpose
-- (`shop-subscribe`, registered FIRST, precisely to prove that a pre-existing tenant whose slug
-- happens to end in a reserved word keeps its own inbound mail once `shop` is ALSO registered).
-- A blanket suffix ban does not just block a hypothetical attacker's slug choice; it would also
-- permanently forbid a legitimate business whose name genuinely ends in "subscribe" from ever
-- signing up, for a risk the parser fix already closes completely (proven by RT-02's own
-- end-to-end assertions: zero rows land in the wrong tenant, and the victim's own catch-all still
-- works). Trading a real, permanent product restriction for a defence the parser already
-- provides is not a good trade, so this migration reserves only what can be reserved with NO
-- collateral cost: the five intent words as a COMPLETE slug match (nobody's business is named
-- exactly "subscribe"), and the three token-bearing suffix shapes, which `resolveAddress.ts`
-- already notes are unreachable under the 32-character slug limit today but are cheap to close
-- for good rather than leave contingent on that limit never changing.

ALTER TABLE tenants
  ADD CONSTRAINT tenants_slug_not_reserved_word
    CHECK (slug::text !~ '^(subscribe|confirm|file|unsub)$');

-- Defence in depth against a future token-length change: `-confirm-<token>`, `-file-<token>` and
-- `-unsub-<token>` are today unreachable (26-char base32 tokens overflow the 32-char slug cap),
-- but a slug ending in one of these shapes would parse as a DASH candidate carrying a live
-- intent, exactly like RT-02's `-subscribe` case — reserve the shape now rather than the day the
-- token grammar changes.
ALTER TABLE tenants
  ADD CONSTRAINT tenants_slug_no_reserved_token_suffix
    CHECK (slug::text !~ '-(confirm|file|unsub)-[a-z2-7]{10,}$');
