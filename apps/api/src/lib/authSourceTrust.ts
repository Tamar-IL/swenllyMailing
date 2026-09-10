/**
 * apps/api/src/lib/authSourceTrust.ts — RT4-04 (AI red team, pass 4, HIGH,
 * `docs/review/31-red-team-pass4.md`) / Round 12 (binding, `docs/design/13-orchestrator-
 * decisions.md`): the ONE predicate that decides whether an `AuthResults.source` reading is
 * provider-sourced.
 *
 * BEFORE THIS FILE, the decision was made TWICE, and had drifted. `adapters/mailgun/
 * authResults.ts` has never granted a `pass` on anything but `source === 'field'` — a HEADER's
 * `pass` is always downgraded (that file's own RT-01 amendment: "our authserv-id … is Mailgun's
 * own public, documented identifier … a header claiming it proves nothing about WHO wrote it").
 * But `domain/inbound/diagnostics.ts#classifyAuthservIdSource` independently mapped
 * `source === 'header'` to `'provider_header'` — a bucket the runbook (`docs/30-runbook.md` §2
 * step 4(d)) tells an operator to read as confirmation of `MAILGUN_INBOUND_AUTHSERV_ID`. An
 * unauthenticated sender who writes a bare `Authentication-Results` HEADER carrying our own
 * public, documented authserv-id — no field, no SPF/DKIM evidence — landed in the "trusted,
 * provider-sourced" bucket even though the exact same text could never grant a `pass` at the
 * gate. RT4-04 reproduced the runbook's own step 4(d) pass criterion end to end, manufactured by a
 * stranger, in a deployment where the provider stamps nothing at all.
 *
 * A single-line predicate gets its own file, rather than living inside the grammar file it sits
 * beside, because it IS a trust decision — `lib/authResultsGrammar.ts`'s own header is explicit
 * that that file "makes NO trust decision" — and `domain/**` may import `lib/**` but never
 * `adapters/**` (`test/arch/imports.test.ts` is a build gate, not a convention). So the one
 * function both the adapter and a domain module must agree on can only live in the one layer both
 * are allowed to reach. `adapters/mailgun/authResults.ts` re-exports it (so
 * "one exported function in authResults.ts" is also true of the adapter's own public surface);
 * `domain/inbound/diagnostics.ts` imports the implementation from here directly, the same pattern
 * it already uses for `parseAuthenticationResults`.
 */
import type { AuthSource } from '../ports/types.ts';

/**
 * `true` only for `'field'` — the provider's own structured Shape-B reading, with its OWN
 * embedded authserv-id matched against the configured one. `'header'` is read for
 * corroboration/fallback only and NEVER grants a `pass` on its own; `'none'` is nothing this
 * codebase trusted at all. A bare header claiming our id, with no provider field alongside it, is
 * therefore `sender_claimed` to the diagnostic — never `provider_header` — even though
 * `source === 'header'` is itself a legitimate, named `AuthSource` value (a header IS read and
 * reported; it is simply never treated as trusted evidence, at the gate or in the diagnostic).
 */
export function isProviderTrustedAuthSource(source: AuthSource): boolean {
  return source === 'field';
}
