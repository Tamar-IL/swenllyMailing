/**
 * apps/api/src/lib/authResultsGrammar.ts — the RFC 8601 `Authentication-Results` VALUE grammar,
 * and nothing else.
 *
 * Extracted from `adapters/mailgun/authResults.ts` (S-3, `docs/review/25-critic.md`, item 1) so
 * `domain/inbound/diagnostics.ts` can read an authserv-id back out of already-rejected evidence
 * for the operator diagnostic WITHOUT `domain/**` importing `adapters/**` — architecture §2's
 * import boundary (`test/arch/imports.test.ts`) is a build gate, not a convention, precisely to
 * stop exactly this kind of shortcut.
 *
 * THIS FILE IS GRAMMAR ONLY — parsing shape into fields. It makes NO trust decision: it does not
 * know what an authserv-id match means, does not downgrade an unverifiable `pass`, and does not
 * decide what counts as "complete" evidence. Every one of those decisions stays in
 * `adapters/mailgun/authResults.ts`, unchanged, which imports its two functions from here instead
 * of defining them locally — a pure relocation, not a behavior change. `docs/lessons.md` calls
 * this out explicitly so a future change to either file does not assume the other secretly moved.
 */
import type { Verdict } from '../ports/types.ts';

/** RFC 8601 result keywords we recognise. Anything else parses to `unparseable`. */
const VERDICTS: ReadonlySet<string> = new Set(['pass', 'fail', 'softfail', 'neutral', 'none', 'temperror', 'permerror', 'policy']);

export const toVerdict = (raw: string | undefined): Verdict => {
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
