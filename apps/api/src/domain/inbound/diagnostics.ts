/**
 * apps/api/src/domain/inbound/diagnostics.ts — S-3 (`docs/review/25-critic.md`), item 1: the
 * observe-only bring-up diagnostic.
 *
 * "While INBOUND_AUTHRESULTS_VERIFIED=false every message quarantines (correct). Make that state
 * DIAGNOSTIC." This module answers exactly that, and nothing else: it classifies what
 * `evaluateAuthGate` would have decided had the C-1 interlock been ON, so an operator staring at
 * a wall of `authresults_unverified` quarantines can tell "the interlock is protecting me from an
 * unverifiable channel" from "MAILGUN_INBOUND_AUTHSERV_ID is typed wrong and every subscribe is
 * silently dying" — BEFORE flipping the interlock, per the runbook's live-verification procedure.
 *
 * This is read-only, exploratory classification layered ON TOP of `authGate.ts` — it never
 * changes what the gate actually decides (the real call in `pipeline.ts` still passes the REAL
 * `authresultsVerified` value; this module always asks the hypothetical "if it were true" question
 * for the diagnostic column alone) and it reuses `lib/authResultsGrammar.ts`'s
 * `parseAuthenticationResults` — the same GRAMMAR `adapters/mailgun/authResults.ts` parses with —
 * to read the authserv-id a message carried. It does not re-implement or second-guess that
 * parser, and it never imports the adapter itself (architecture §2's import boundary): the
 * grammar was extracted to `lib/` for exactly this reuse — see that file's own header.
 */
import { evaluateAuthGate } from './authGate.ts';
import { parseAuthenticationResults } from '../../lib/authResultsGrammar.ts';
import type { AuthResults } from '../../ports/types.ts';

/** The closed set `inbound_quarantine.would_have_been` accepts (migration 0110's CHECK). */
export type WouldHaveBeen = 'pass' | 'fail' | 'absent' | 'unparseable' | 'injection_suspected';

/**
 * RT3-01 (AI red team, pass 3) / critic N-2: WHERE the observed authserv-id string came from —
 * migration 0160's `observed_authserv_id_source`. `'provider_field'`/`'provider_header'` mean
 * `readAuthResults` matched this id against our configured one on a TRUSTED channel (`auth.source`
 * was `'field'`/`'header'`) — the only shape corroborated by a checkable claim of origin.
 * `'sender_claimed'` means the text was read back out of a REJECTED claim (a foreign or unmatched
 * authserv-id) — this is exactly the attacker-writable case RT3-01 exploited, and it must never be
 * presented to an operator as if it were provider evidence.
 */
export type AuthservIdSource = 'provider_field' | 'provider_header' | 'sender_claimed';

export type QuarantineDiagnostic = {
  wouldHaveBeen: WouldHaveBeen;
  /** Machine-readable detail for the operator summary endpoint — never free text a reviewer has
   *  to re-parse to answer "how many were dmarc_not_aligned vs dmarc_domain_unknown". */
  detail: { reason: string; dmarc: AuthResults['dmarc']; source: AuthResults['source'] };
  /** The authserv-id embedded in whatever this message carried, if any could be read at all — for
   *  Shape A (JSON) there is none to read, which is `null`, not an error. */
  observedAuthservId: string | null;
  /** `null` exactly when `observedAuthservId` is `null` — see `AuthservIdSource` above. */
  observedAuthservIdSource: AuthservIdSource | null;
  /** RT3-01/N-2: true only for a `provider_field` reading that was ALSO corroborated by an
   *  agreeing header on the same message. Always `false` for `provider_header`/`sender_claimed`. */
  observedAuthservHeaderCorroborated: boolean;
  configuredAuthservId: string;
};

/**
 * `auth.raw` is the ONE field the auth-results reader kept "for the quarantine record" without
 * re-parsing it (`authResults.ts`'s own rule: raw text is kept, never re-parsed downstream, for
 * every decision that MATTERS). This is the one exception, and it is deliberately inert: reading
 * an authserv-id back out of already-rejected text changes no verdict — it only tells an operator
 * what string was present, which is precisely what they need to validate the config against real
 * traffic before trusting anything computed from it.
 */
function observedAuthservId(raw: string | null): string | null {
  if (!raw) return null;
  const trimmed = raw.trim();
  if (trimmed.startsWith('{')) return null; // Shape A (JSON): no authserv-id exists in this shape
  try {
    return parseAuthenticationResults(trimmed).authservId;
  } catch {
    return null;
  }
}

/**
 * RT3-01/N-2: classify WHERE `auth.raw` came from. `readAuthResults` (`adapters/mailgun/
 * authResults.ts`) sets `source: 'field'`/`'header'` ONLY for a reading it matched against our
 * configured authserv-id on a trusted channel — that is precisely the corroborating fact this
 * diagnostic must preserve. `source: 'none'` with a non-null `raw` is the OTHER case: text the
 * adapter saw and REJECTED (`rejectedRaw` — a foreign or unmatched claim, or a field/header
 * disagreement), which is the sender's own, unauthenticated text and nothing else. `raw === null`
 * (already filtered by the caller) means there is no id here to attribute at all.
 */
function classifyAuthservIdSource(auth: AuthResults): AuthservIdSource {
  if (auth.source === 'field') return 'provider_field';
  if (auth.source === 'header') return 'provider_header';
  return 'sender_claimed';
}

function classify(hypothetical: ReturnType<typeof evaluateAuthGate>, auth: AuthResults): WouldHaveBeen {
  if (hypothetical.ok) return 'pass';
  switch (hypothetical.reason) {
    case 'authresults_injection_suspected':
      return 'injection_suspected';
    case 'authresults_incomplete':
    case 'evaluation_threw':
    case 'from_unparseable':
    case 'dmarc_domain_unknown':
      return 'unparseable';
    case 'dmarc_not_pass':
    case 'dmarc_not_aligned':
      return auth.dmarc === 'absent' ? 'absent' : 'fail';
    // Unreachable in practice — `hypothetical` is always evaluated with authresultsVerified=true
    // below — kept so the switch stays exhaustive against authGate.ts's real reason union.
    case 'authresults_unverified':
      return 'fail';
  }
}

/**
 * The diagnostic for one quarantined message. Always computed with the interlock forced ON
 * (`evaluateAuthGate(auth, fromDomain, true)`), regardless of the deployment's REAL
 * `INBOUND_AUTHRESULTS_VERIFIED` value — that is the entire point: "what would the gate have
 * decided had the interlock been on".
 */
export function diagnoseQuarantine(
  auth: AuthResults, fromDomain: string | null, configuredAuthservId: string,
): QuarantineDiagnostic {
  const hypothetical = evaluateAuthGate(auth, fromDomain, true);
  const id = observedAuthservId(auth.raw);
  return {
    wouldHaveBeen: classify(hypothetical, auth),
    detail: {
      reason: hypothetical.ok ? 'pass' : hypothetical.reason,
      dmarc: auth.dmarc, source: auth.source,
    },
    observedAuthservId: id,
    // RT3-01/N-2: no id, no attribution — kept null/false together (migration 0160's own CHECK).
    observedAuthservIdSource: id === null ? null : classifyAuthservIdSource(auth),
    observedAuthservHeaderCorroborated: id !== null && auth.source === 'field'
      ? (auth.headerCorroborated ?? false) : false,
    configuredAuthservId,
  };
}
