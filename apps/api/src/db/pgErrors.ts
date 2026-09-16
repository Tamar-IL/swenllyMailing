/**
 * apps/api/src/db/pgErrors.ts — a small, shared way to recognise ONE specific constraint
 * violation, never a bare error code.
 *
 * RT6-03 (`docs/review/35-red-team-drive-pass2.md`): "one Google account may not back two
 * tenants" was implemented as a unique index and NOTHING that read the `23505` it raises — the
 * violation propagated out of `handleCallback` as an unhandled exception (a 500), not the refusal
 * architecture §1.6 specifies. CLAUDE.md §3's own rule for this class of bug: "never catch on a
 * bare `23505`" — a database can raise that code for ANY unique constraint, including ones this
 * call site has no business turning into a business-level refusal. `isUniqueViolation` is
 * therefore always called with the constraint name it is checking FOR, and every caller in this
 * codebase must name one explicitly — there is no overload that skips it.
 */
export function isUniqueViolation(err: unknown, constraint: string): boolean {
  return (
    typeof err === 'object' && err !== null
    && (err as { code?: unknown }).code === '23505'
    && (err as { constraint?: unknown }).constraint === constraint
  );
}
