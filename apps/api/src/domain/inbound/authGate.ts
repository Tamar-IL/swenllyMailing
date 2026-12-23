/**
 * apps/api/src/domain/inbound/authGate.ts — AC-I2, the fail-closed DMARC gate (architecture §6.2).
 *
 * THE GATE:
 *
 *     proceed  ⇔  authresultsVerified === true
 *                 AND auth.dmarc === 'pass'
 *                 AND NOT auth.ambiguous
 *                 AND organizationalDomain(auth.dmarcFromDomain) === organizationalDomain(from.domain)
 *     otherwise → QUARANTINE
 *
 * "Fail-closed" is spelled out because `absent` is the case a naive implementation gets wrong:
 * `absent`, `unparseable`, `none`, `neutral`, `softfail`, `fail`, a missing header, an unreadable
 * header, a header from an unknown authserv-id, and ANY exception thrown while reading the auth
 * results are all treated **identically to `fail`**. There is no "unknown → allow" branch, and
 * no "SPF passed so it is probably fine" branch — `research/03 §2` is explicit that either can
 * pass for the *attacker's* domain while `From:` is forged.
 *
 * ---------------------------------------------------------------------------------------------
 * AMENDMENT (2026-09-08, C-1, `docs/review/25-critic.md`). THE INTERLOCK, checked FIRST.
 *
 * `adapters/mailgun/authResults.ts`'s only `pass`-granting path — the provider's structured field,
 * with its own embedded authserv-id matching ours — is, by construction, indistinguishable
 * byte-for-byte from a sender writing that same (public, documented) authserv-id into their own
 * message (RT-01). Whether Mailgun's own receiving MTA strips or ranks a sender-forged
 * `Authentication-Results` claiming its own id (RFC 8601 §5) is a fact only a captured LIVE
 * payload can settle — so trusting that path at all is an assumption, not a proof, and CLAUDE.md
 * §3 is explicit that an unverified assumption a control rests on is a blocker, not a note: it
 * goes in code as a fail-closed interlock. While `authresultsVerified` (`INBOUND_AUTHRESULTS_
 * VERIFIED`, default `false`) is false, this gate NEVER returns `ok: true` — every message
 * quarantines as `authresults_unverified`, regardless of what `auth` says, because the value of
 * `auth.dmarc` is exactly the thing that cannot yet be trusted. Flip it only after performing the
 * live verification procedure in `docs/30-runbook.md` and filing its evidence.
 *
 * WHAT REMAINS UNVERIFIABLE EVEN AFTER THE INTERLOCK IS FLIPPED: a message whose ONLY authoritative
 * evidence is a `Shape B` field carrying our own authserv-id (`readAuthResults`'s trusted path),
 * with NO corroborating or contradicting `Authentication-Results` header at all, is — by the
 * critic's own analysis — literally the same bytes a genuine Mailgun-computed field and a sender's
 * bare-field forgery would both produce; there is no signal in this codebase, or achievable
 * without a live payload, that tells the two apart. The live verification procedure is what
 * settles it (by confirming, against a real forged live payload, whether Mailgun's own behaviour
 * makes that forgery unreachable in practice); the interlock is what makes the residual safe until
 * that has been done — not a code-level corroboration rule. (A rule that instead REQUIRED a
 * corroborating header for every field-based pass was tried in the parallel red-team pass and
 * rejected: Mailgun's RFC-normal shape — field AND header both present and agreeing — is
 * indistinguishable at that check from the disagreeing/absent cases, so a blanket corroboration
 * requirement quarantines legitimate mail wholesale rather than closing the gap. See
 * `docs/lessons.md`.) What CAN be closed without live data, and is, by the check below: two
 * authoritative sources that are BOTH present and say different things, or two headers that both
 * claim our id — that is structural evidence of tampering regardless of which side is genuine.
 * ---------------------------------------------------------------------------------------------
 *
 * AMENDMENT (2026-12-23). The live procedure was run and the field channel failed it, so the live
 * adapter now verifies the sender's DKIM signature itself (`auth.source === 'verified'`, see
 * `adapters/mailgun/verifySender.ts`) and returns no `pass` from any header or field. This gate and
 * the interlock are unchanged.
 *
 * The gate applies to EVERY inbound intent, including `+confirm-` and `+unsub-`. A confirmation
 * is a consent record; it must be as authenticated as the request.
 *
 * A quarantine sends NO MAIL to the purported sender. Replying would make the platform a
 * spoof-amplifier: the "sender" is the victim, not the attacker.
 */
import { domainsAligned, organizationalDomain } from '../../lib/emailAddress.ts';
import type { AuthResults } from '../../ports/types.ts';

export type AuthGateReason =
  | 'authresults_unverified'
  | 'dmarc_not_pass'
  | 'authresults_incomplete'
  | 'authresults_injection_suspected'
  | 'dmarc_domain_unknown'
  | 'dmarc_not_aligned'
  | 'from_unparseable'
  | 'evaluation_threw';

export type AuthGateResult =
  | { ok: true; source: AuthResults['source']; ambiguous: boolean }
  | { ok: false; reason: AuthGateReason; detail: string };

/**
 * `authresultsVerified` states the posture explicitly at EVERY call site, with no default.
 *
 * ---------------------------------------------------------------------------------------------
 * AMENDMENT (fix round 6A, critic C-1 residual (i), `docs/review/29-critic-final.md`). The
 * parameter used to default to `true` for the narrow case of a unit-level call testing the
 * combine/agreement logic in `authResults.ts` itself. The critic named the residual: a default
 * that happens to be safe today is still a THIRD argument a future call site can silently omit —
 * and the one call that matters (`pipeline.ts`'s stage ②, the only place a real message's fate is
 * decided) would then silently start trusting an unverified channel instead of failing loudly.
 * CLAUDE.md §3: "a trust rule applies at every entrance" — a default is not an entrance, it is a
 * missing one. The parameter is now REQUIRED; every call site in the tree (production and test)
 * passes it explicitly, and `test/arch/authGateRequiresInterlock.test.ts` fails the build on any
 * source file that calls `evaluateAuthGate(` with fewer than three arguments, so a future two-
 * argument call is a build failure, not a silent trust decision.
 * ---------------------------------------------------------------------------------------------
 */
export function evaluateAuthGate(
  auth: AuthResults, fromDomain: string | null, authresultsVerified: boolean,
): AuthGateResult {
  try {
    // C-1 interlock — checked before anything else. See the file header above.
    if (!authresultsVerified) {
      return {
        ok: false, reason: 'authresults_unverified',
        detail: 'INBOUND_AUTHRESULTS_VERIFIED is false: the live verification procedure in '
          + 'docs/30-runbook.md has not been recorded as performed, so no auth-results verdict can '
          + 'be trusted yet — every message quarantines until it is',
      };
    }
    // RT2-02: a trusted field that CLAIMED `dmarc=pass` but was missing the SPF/DKIM/header.from
    // shape a genuine provider stamp always carries is downgraded upstream (`authResults.ts`) —
    // named here, precisely, rather than folded into the generic `dmarc_not_pass` below, so the
    // quarantine record says a shape was incomplete, not merely that it failed.
    if (auth.incomplete) {
      return {
        ok: false, reason: 'authresults_incomplete',
        detail: 'a field claimed dmarc=pass without the SPF/DKIM/header.from shape a genuine '
          + 'provider stamp carries alongside it — a bare claim is not evidence',
      };
    }
    if (auth.dmarc !== 'pass') {
      return {
        ok: false, reason: 'dmarc_not_pass',
        detail: `dmarc=${auth.dmarc} (source=${auth.source})`,
      };
    }
    // RT-01 item 4 / RFC 8601 §5 ordering: `ambiguous` is set by `readAuthResults` when either
    // (a) `message-headers` carries more than one `Authentication-Results` claiming our authserv-
    // id, or (b) the structured FIELD and a same-id HEADER are both present and disagree. Either
    // shape is structural evidence that something wrote a SECOND claim into a channel that should
    // carry at most one — genuine traffic never produces it, so it is safe to refuse regardless of
    // which side (if either) is the provider's own. `ambiguous` was computed and never consumed
    // before this amendment, so a message exhibiting it passed regardless of which claim "won". A
    // signal no control reads is a comment pretending to be a defence — refuse on it explicitly.
    if (auth.ambiguous) {
      return {
        ok: false, reason: 'authresults_injection_suspected',
        detail: 'more than one authentication source claimed our authserv-id, or the field and '
          + 'header disagreed — two conflicting claims cannot both be trusted',
      };
    }
    if (!fromDomain) {
      return { ok: false, reason: 'from_unparseable', detail: 'the From header did not yield a domain' };
    }
    if (!auth.dmarcFromDomain) {
      // A pass we cannot tie to a domain is not a pass we can act on. If a live provider payload
      // turns out to omit `header.from`, this gate quarantines everything — which is the safe
      // direction and will be loud, and is on the Phase-9 list to re-record.
      return { ok: false, reason: 'dmarc_domain_unknown', detail: 'dmarc=pass with no evaluated domain' };
    }
    if (!domainsAligned(auth.dmarcFromDomain, fromDomain)) {
      return {
        ok: false, reason: 'dmarc_not_aligned',
        detail: `dmarc evaluated ${organizationalDomain(auth.dmarcFromDomain)} but From is ${organizationalDomain(fromDomain)}`,
      };
    }
    return { ok: true, source: auth.source, ambiguous: auth.ambiguous };
  } catch (err) {
    // §6.2: an exception inside the evaluation is a quarantine, never a pass.
    return { ok: false, reason: 'evaluation_threw', detail: err instanceof Error ? err.message : String(err) };
  }
}
