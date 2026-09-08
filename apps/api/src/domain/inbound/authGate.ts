/**
 * apps/api/src/domain/inbound/authGate.ts — AC-I2, the fail-closed DMARC gate (architecture §6.2).
 *
 * THE GATE:
 *
 *     proceed  ⇔  auth.dmarc === 'pass'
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
 * The gate applies to EVERY inbound intent, including `+confirm-` and `+unsub-`. A confirmation
 * is a consent record; it must be as authenticated as the request.
 *
 * A quarantine sends NO MAIL to the purported sender. Replying would make the platform a
 * spoof-amplifier: the "sender" is the victim, not the attacker.
 */
import { domainsAligned, organizationalDomain } from '../../lib/emailAddress.ts';
import type { AuthResults } from '../../ports/types.ts';

export type AuthGateReason =
  | 'dmarc_not_pass'
  | 'dmarc_ambiguous'
  | 'dmarc_domain_unknown'
  | 'dmarc_not_aligned'
  | 'from_unparseable'
  | 'evaluation_threw';

export type AuthGateResult =
  | { ok: true; source: AuthResults['source']; ambiguous: boolean }
  | { ok: false; reason: AuthGateReason; detail: string };

export function evaluateAuthGate(auth: AuthResults, fromDomain: string | null): AuthGateResult {
  try {
    if (auth.dmarc !== 'pass') {
      return {
        ok: false, reason: 'dmarc_not_pass',
        detail: `dmarc=${auth.dmarc} (source=${auth.source})`,
      };
    }
    // RT-01 item 4: `ambiguous` was computed and never consumed, so a message with two headers
    // both claiming our authserv-id passed regardless of which one "won". A signal no control
    // reads is a comment pretending to be a defence — refuse on it explicitly.
    if (auth.ambiguous) {
      return {
        ok: false, reason: 'dmarc_ambiguous',
        detail: 'more than one authentication source claimed a pass and they cannot both be trusted',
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
