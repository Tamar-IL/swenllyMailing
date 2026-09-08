/**
 * apps/api/src/adapters/mailgun/authResults.ts — §6.2, and the single most attackable function
 * in the system.
 *
 * `Authentication-Results` is **attacker-writable message content**. Anyone can put
 * `Authentication-Results: mx.mailgun.org; dmarc=pass header.from=victim.example` into a message
 * they send us. The authserv-id rule is the ENTIRE defense (architecture §10.4), so it is
 * implemented here, once, and `scenarios.dmarcHeaderInjected` exists to keep it honest.
 *
 * The order of trust, highest first:
 *   1. the provider's own STRUCTURED field — data Mailgun computed, not text the sender wrote;
 *   2. an `Authentication-Results` header whose authserv-id EQUALS our configured one exactly.
 *      Every other header is ignored — not down-weighted, ignored;
 *   3. nothing → `{ dmarc: 'absent', source: 'none' }`.
 *
 * Every failure mode collapses to a non-pass verdict. There is no branch in this file that can
 * return `pass` from input it did not understand, and the caller wraps the whole evaluation so
 * that even a thrown exception becomes `unparseable`.
 *
 * UNVERIFIED (architecture §10.1): the exact NAME and SHAPE of Mailgun's structured auth field
 * is not confirmed — `research/05 §1` cites the 2026 release note ("Authentication results now
 * included in inbound route URL posts") but no field-level documentation was reachable. We read
 * the candidate names below and fall back to the header path. Phase 9 re-records this against a
 * live payload; until then `test/fixtures/providers/manifest.json` marks it `unverified`.
 */
import type { AuthResults, Header, Verdict } from '../../ports/types.ts';

/** RFC 8601 result keywords we recognise. Anything else parses to `unparseable`. */
const VERDICTS: ReadonlySet<string> = new Set(['pass', 'fail', 'softfail', 'neutral', 'none', 'temperror', 'permerror', 'policy']);

const toVerdict = (raw: string | undefined): Verdict => {
  if (raw === undefined) return 'absent';
  const v = raw.trim().toLowerCase();
  if (v === 'pass') return 'pass';
  if (v === 'fail') return 'fail';
  if (v === 'softfail') return 'softfail';
  if (v === 'neutral') return 'neutral';
  if (v === 'none') return 'none';
  // temperror / permerror / policy / anything unknown: NOT a pass, and not silently a fail
  // either — `unparseable` is its own verdict so the quarantine record says what we saw.
  return VERDICTS.has(v) ? 'unparseable' : 'unparseable';
};

export type ParsedAuthenticationResults = {
  authservId: string | null;
  spf: Verdict;
  dkim: Verdict;
  dmarc: Verdict;
  dmarcFromDomain: string | null;
};

/** Strip RFC 5322 comments — `dmarc=pass (p=none) header.from=x` — without touching quotes. */
function stripComments(s: string): string {
  let depth = 0;
  let out = '';
  for (const ch of s) {
    if (ch === '(') depth++;
    else if (ch === ')') { if (depth > 0) depth--; }
    else if (depth === 0) out += ch;
  }
  return out;
}

/**
 * Parse one `Authentication-Results` VALUE (the part after the header name).
 * Shape: `authserv-id [version] ; method=result [ptype.property=value ...] ; ...`
 */
export function parseAuthenticationResults(value: string): ParsedAuthenticationResults {
  const clauses = stripComments(value).split(';').map((c) => c.trim()).filter((c) => c.length > 0);
  const idClause = clauses.shift() ?? '';
  // `mx.mailgun.org 1` -> `mx.mailgun.org`. An empty or whitespace-only id is not an id.
  const authservId = idClause.split(/\s+/)[0]?.toLowerCase() || null;

  const result: ParsedAuthenticationResults = {
    authservId, spf: 'absent', dkim: 'absent', dmarc: 'absent', dmarcFromDomain: null,
  };

  for (const clause of clauses) {
    const tokens = clause.split(/\s+/).filter((t) => t.length > 0);
    const first = tokens[0];
    if (!first) continue;
    const eq = first.indexOf('=');
    if (eq <= 0) continue;
    const method = first.slice(0, eq).toLowerCase();
    const verdict = toVerdict(first.slice(eq + 1));

    if (method === 'spf') result.spf = verdict;
    else if (method === 'dkim') result.dkim = verdict;
    else if (method === 'dmarc') {
      result.dmarc = verdict;
      for (const token of tokens.slice(1)) {
        const [k, ...rest] = token.split('=');
        if (k?.toLowerCase() === 'header.from' && rest.length > 0) {
          result.dmarcFromDomain = rest.join('=').replace(/^"|"$/g, '').trim().toLowerCase() || null;
        }
      }
    }
  }

  return result;
}

/** Candidate names for the provider's structured field. See the UNVERIFIED note above. */
const STRUCTURED_FIELD_NAMES = ['authentication-results', 'x-mailgun-authentication-results'] as const;

const absent = (raw: string | null = null): AuthResults => ({
  spf: 'absent', dkim: 'absent', dmarc: 'absent', dmarcFromDomain: null, source: 'none', raw, ambiguous: false,
});

const unparseable = (raw: string | null): AuthResults => ({
  spf: 'unparseable', dkim: 'unparseable', dmarc: 'unparseable', dmarcFromDomain: null,
  source: 'none', raw, ambiguous: false,
});

/**
 * The §6.2 reader. `authservId` is `config.inbound.authservId`.
 *
 * The whole body is wrapped: any exception returns `unparseable`, which the gate treats exactly
 * like `fail`. There is no "unknown → allow" branch anywhere in this function.
 */
export function readAuthResults(
  fields: ReadonlyMap<string, string>,
  headers: readonly Header[],
  authservId: string,
): AuthResults {
  try {
    const expected = authservId.trim().toLowerCase();

    // ---- 1. the provider's structured field -------------------------------------------------
    for (const name of STRUCTURED_FIELD_NAMES) {
      const raw = fields.get(name);
      if (raw === undefined || raw.trim() === '') continue;

      // Shape A: a JSON object, e.g. {"spf":{"result":"pass"},"dmarc":{"result":"pass", ...}}
      const trimmed = raw.trim();
      if (trimmed.startsWith('{')) {
        const parsed = JSON.parse(trimmed) as Record<string, unknown>;
        const pick = (k: string): string | undefined => {
          const v = parsed[k];
          if (typeof v === 'string') return v;
          if (v && typeof v === 'object' && typeof (v as { result?: unknown }).result === 'string') {
            return (v as { result: string }).result;
          }
          return undefined;
        };
        const dmarcObj = parsed['dmarc'];
        const headerFrom =
          dmarcObj && typeof dmarcObj === 'object' && typeof (dmarcObj as { 'header.from'?: unknown })['header.from'] === 'string'
            ? ((dmarcObj as { 'header.from': string })['header.from']).toLowerCase()
            : null;
        return {
          spf: toVerdict(pick('spf')), dkim: toVerdict(pick('dkim')), dmarc: toVerdict(pick('dmarc')),
          dmarcFromDomain: headerFrom, source: 'field', raw: trimmed, ambiguous: false,
        };
      }

      // Shape B: an Authentication-Results value string.
      const p = parseAuthenticationResults(trimmed);
      return {
        spf: p.spf, dkim: p.dkim, dmarc: p.dmarc, dmarcFromDomain: p.dmarcFromDomain,
        source: 'field', raw: trimmed, ambiguous: false,
      };
    }

    // ---- 2. an Authentication-Results HEADER, and ONLY from our own authserv-id --------------
    // Header order is top-first, so the first match is the one added last — the one our own MX
    // stamped. Anything an attacker prepended sits below it and, if it claims a foreign
    // authserv-id, never enters this list at all.
    const candidates = headers.filter((h) => h.name.toLowerCase() === 'authentication-results');
    const mine = candidates.filter((h) => parseAuthenticationResults(h.value).authservId === expected);

    if (mine.length === 0) {
      // There may well be A-R headers here — they are simply not ours, so they are not evidence.
      return absent(candidates.length > 0 ? candidates.map((h) => h.value).join('\n') : null);
    }

    const chosen = mine[0]!;
    const p = parseAuthenticationResults(chosen.value);
    return {
      spf: p.spf, dkim: p.dkim, dmarc: p.dmarc, dmarcFromDomain: p.dmarcFromDomain,
      source: 'header', raw: chosen.value, ambiguous: mine.length > 1,
    };
  } catch {
    // §6.2: "any exception thrown inside readAuthResults" is treated identically to a fail.
    return unparseable(null);
  }
}
