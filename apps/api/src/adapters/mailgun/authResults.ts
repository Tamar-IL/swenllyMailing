/**
 * apps/api/src/adapters/mailgun/authResults.ts — §6.2, and the single most attackable function
 * in the system.
 *
 * `Authentication-Results` is **attacker-writable message content**. Anyone can put
 * `Authentication-Results: mx.mailgun.org; dmarc=pass header.from=victim.example` into a message
 * they send us. The authserv-id rule is the ENTIRE defense (architecture §10.4), so it is
 * implemented here, once, and `scenarios.dmarcHeaderInjected` exists to keep it honest.
 *
 * ---------------------------------------------------------------------------------------------
 * AMENDMENT (2026-09-08, Trust & Safety, RT-01 — CRITICAL, `docs/review/22-red-team.md`).
 *
 * RT-01 broke the paragraph above in two independent ways, and the fix changes the trust model,
 * not just a bug:
 *
 *   1. The authserv-id rule was applied on the HEADER path only. The FIELD path (below) returned
 *      a `Shape B` value's verdict verbatim, on the UNVERIFIED assumption that
 *      `fields['authentication-results']` can only have been written by Mailgun. It is false for
 *      a fully-parsed route: Mailgun posts every MIME header of the incoming message as its own
 *      form parameter, so a sender's own `authentication-results:` header becomes this field.
 *   2. Even fixed, a `Shape A` (JSON) value carries no authserv-id AT ALL — there is nothing in
 *      that shape to verify against — and `x-mailgun-authentication-results` is not a name this
 *      codebase has ever confirmed Mailgun uniquely owns (RT-01 forged it "in exactly the same
 *      way" as the plain field). And the HEADER path has the same hole one level up: our own
 *      authserv-id (`mx.mailgun.org`) is Mailgun's own public, documented identifier, not a
 *      secret — a header claiming it proves nothing about WHO wrote the header if our own MX
 *      happened to stamp nothing this time.
 *
 * "Which field name is genuinely provider-computed" cannot be settled without a captured live
 * payload (architecture §10.1, §3 of the red-team report) — so the fix does not pretend to know.
 * Instead it picks the ONE reading this file can defend without that payload, and downgrades
 * every other reading rather than deleting it outright (deleting a `fail` is safe to skip; a
 * verdict this file cannot vouch for must never resolve to a `pass`):
 *
 *   - `Shape B` (an A-R value string) in the FIELD, with its OWN authserv-id matching ours
 *     exactly: the one channel that carries a checkable claim of origin. TRUSTED for `pass`.
 *   - `Shape A` (JSON) in the field: no authserv-id to check, ever. Any verdict it reports is
 *     DOWNGRADED — a claimed `pass` becomes `unparseable`; a claimed `fail` stays `fail` (a
 *     downgrade can only make the gate MORE restrictive, never less, so a non-pass verdict is
 *     harmless to keep).
 *   - `x-mailgun-authentication-results`: DROPPED. Not read at all — RT-01 forged it exactly like
 *     the plain field, and this codebase has never confirmed Mailgun uniquely owns that name.
 *   - The HEADER (`Authentication-Results`, authserv-id matched, from `message-headers`): read
 *     and reported honestly, but a claimed `pass` is DOWNGRADED the same way as Shape A — a
 *     matching id string is not proof Mailgun stamped it. A header's `fail`/`softfail`/etc. is
 *     still trusted (again: only makes the gate stricter).
 *   - FIELD and HEADER both present and DISAGREE (after the above downgrades): `unparseable`,
 *     `ambiguous: true` — two sources that contradict each other are worse than either alone.
 *   - `ambiguous` (either from two same-id headers, or from a field/header disagreement) is now
 *     CONSUMED by `authGate.ts`, which refuses on it. A signal no control reads is a comment
 *     pretending to be a defence (RT-01 item 4).
 *
 * Net effect: the only way this file returns `pass` is a `Shape B` field whose OWN embedded
 * authserv-id equals the configured one exactly. Everything else — a foreign id, no id, an id
 * with no verifiable owner, a bare header — is evidence this file can use to refuse, never to
 * admit. See `docs/design/10-architecture.md §6.2` for the architecture-level amendment this
 * mirrors, and `config.ts` for the accompanying fix (the accepted authserv-id is now a required,
 * non-guessable production config value, not a silent default).
 * ---------------------------------------------------------------------------------------------
 *
 * UNVERIFIED (architecture §10.1): the exact NAME and SHAPE of Mailgun's structured auth field
 * is not confirmed — `research/05 §1` cites the 2026 release note ("Authentication results now
 * included in inbound route URL posts") but no field-level documentation was reachable. Phase 9
 * re-records this against a live payload; until then `test/fixtures/providers/manifest.json`
 * marks it `unverified`.
 *
 * ---------------------------------------------------------------------------------------------
 * AMENDMENT (2026-09-08, Trust & Safety pass 2, RT2-01 + RT2-02, `docs/review/23-red-team-pass2.md`).
 * The round-1 fix above introduced its own pair of defects, closed together because fixing either
 * alone reopens the other:
 *
 *   RT2-01 — the field/header "disagree" comparison at step 3 compared the FIELD's raw reading
 *   against the HEADER's reading AFTER `downgradeUnverifiedPass` had already turned the header's
 *   own `pass` into `unparseable`. So the one shape RFC 8601 calls normal — an MTA both stamps an
 *   `Authentication-Results` HEADER and Mailgun's structured FIELD carries the identical value —
 *   read as a "disagreement" (`pass` vs. the header's downgraded `unparseable`) and quarantined
 *   100% of genuine mail in any deployment where Mailgun supplies both.
 *
 *   THE FIX: compare the PRE-DOWNGRADE verdicts. Two sources reporting the identical underlying
 *   result is corroboration, not tampering — trust is then applied to the ONE channel this file
 *   can defend (the field's own authserv-id match), exactly as if the header had never been
 *   present; the header's downgraded reading is never itself promoted to a `pass`. Only a REAL
 *   pre-downgrade disagreement (the field and a same-id header reporting DIFFERENT verdicts) is
 *   still `unparseable`, `ambiguous: true` — that remains structural evidence of tampering
 *   regardless of which side is genuine, and is unaffected by this fix.
 *
 *   RT2-02 — the accidental thing standing between an attacker and a `pass` was RT2-01's
 *   over-strict rule, not a real control: a bare `authentication-results: <our id>; dmarc=pass
 *   header.from=<victim>` field — three tokens, no SPF or DKIM evidence, no header to "disagree"
 *   with — sailed through the trusted Shape-B path exactly as RT-01 first reported, the moment
 *   RT2-01 is fixed the obvious way.
 *
 *   THE FIX (what can be implemented honestly without a captured live payload — see the residual
 *   below): a trusted Shape-B field may grant `pass` only when it carries the FULL provider shape
 *   a genuine stamp always carries alongside a `dmarc=pass` — an `spf=` clause, a `dkim=` clause,
 *   and a `header.from=` value. A field missing any of those is not "provider evidence with a
 *   different chosen mechanism"; it is a person typing the minimum string that reads as a pass.
 *   Such a field's `dmarc` is downgraded to `unparseable` and marked `incomplete: true`
 *   (`ports/types.ts`), which `authGate.ts` reports as `authresults_incomplete` rather than the
 *   generic `dmarc_not_pass`, so the quarantine record names exactly what was missing. SPF/DKIM
 *   are required to be PRESENT (not `absent`), not required to individually be `pass` — DMARC can
 *   legitimately pass via alignment on only one of the two mechanisms, so demanding both individual
 *   passes would refuse mail a real provider verdict would accept.
 *
 *   RESIDUAL, stated precisely, after both fixes: a message whose ONLY authoritative evidence is
 *   a Shape-B field carrying the FULL shape (SPF clause, DKIM clause, `dmarc=pass`, a
 *   `header.from` matching the message's actual From) and NO corroborating or contradicting
 *   `Authentication-Results` header at all is — as the critic's C-1 analysis already established —
 *   byte-for-byte identical to what a genuine Mailgun-computed field and a sender who has read
 *   this very file and copied the full shape would both produce. Requiring SPF/DKIM/header.from
 *   presence closes the CHEAP forgery (RT2-02's three-token case); it does not, and cannot without
 *   a live payload, close a forgery that bothers to fabricate all four fields. That gap is exactly
 *   what `INBOUND_AUTHRESULTS_VERIFIED` (`authGate.ts`'s C-1 interlock) exists to hold closed in
 *   the meantime: while it is `false` (the shipped default), this file's `pass` is never trusted by
 *   the gate at all, full stop, regardless of how complete the shape is. Completeness makes the
 *   interlock's eventual live-verification procedure meaningful to run (it is now checking a
 *   shape a real provider stamp would actually have) — it does not substitute for it, and this
 *   file makes no claim that it does.
 * ---------------------------------------------------------------------------------------------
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

/** RT-01: a verdict this file cannot tie to a checkable authserv-id may never read as a `pass` —
 *  that is exactly the shape of the attack. A non-pass verdict is kept as-is: downgrading can
 *  only make the fail-closed gate MORE restrictive, never less. */
const downgradeUnverifiedPass = (v: Verdict): Verdict => (v === 'pass' ? 'unparseable' : v);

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

const absent = (raw: string | null = null): AuthResults => ({
  spf: 'absent', dkim: 'absent', dmarc: 'absent', dmarcFromDomain: null, source: 'none', raw, ambiguous: false,
});

const unparseable = (raw: string | null): AuthResults => ({
  spf: 'unparseable', dkim: 'unparseable', dmarc: 'unparseable', dmarcFromDomain: null,
  source: 'none', raw, ambiguous: false,
});

type Reading = {
  spf: Verdict; dkim: Verdict; dmarc: Verdict; dmarcFromDomain: string | null; raw: string;
  incomplete?: boolean;
};

/**
 * RT2-02: a trusted Shape-B `dmarc=pass` is evidence only when it carries the shape a genuine
 * provider stamp always carries alongside it. SPF/DKIM must be PRESENT (not `absent`) — not
 * necessarily individually `pass`, since DMARC can legitimately pass via alignment on only one
 * mechanism — and `header.from` must be present so the gate has a domain to align against.
 */
function isCompleteDmarcPass(p: Pick<ParsedAuthenticationResults, 'spf' | 'dkim' | 'dmarc' | 'dmarcFromDomain'>): boolean {
  return p.dmarc !== 'pass' || (p.spf !== 'absent' && p.dkim !== 'absent' && p.dmarcFromDomain !== null);
}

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
    // Raw text this function SAW but did not trust, kept only so the quarantine record shows
    // what was rejected and why — never re-parsed, never a source of a verdict.
    const rejectedRaw: string[] = [];

    // ---- 1. the provider's structured FIELD -------------------------------------------------
    // Only the exact name `authentication-results`. `x-mailgun-authentication-results` is NOT
    // read (RT-01 amendment above: forgeable identically, and never confirmed provider-owned).
    let fieldReading: Reading | null = null;
    // RT2-01: the field's PRE-downgrade verdicts, kept ONLY for the header-agreement comparison
    // in step 3 below — never themselves a source of a verdict this function returns.
    let fieldRawVerdict: { spf: Verdict; dkim: Verdict; dmarc: Verdict } | null = null;
    const rawField = fields.get('authentication-results');
    if (rawField !== undefined && rawField.trim() !== '') {
      const trimmed = rawField.trim();

      if (trimmed.startsWith('{')) {
        // Shape A: JSON. There is no authserv-id in this shape — it can never be tied to our
        // configured id, so any `pass` it reports is downgraded (RT-01 forgery #3).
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
        const rawSpf = toVerdict(pick('spf'));
        const rawDkim = toVerdict(pick('dkim'));
        const rawDmarc = toVerdict(pick('dmarc'));
        fieldRawVerdict = { spf: rawSpf, dkim: rawDkim, dmarc: rawDmarc };
        fieldReading = {
          spf: downgradeUnverifiedPass(rawSpf), dkim: downgradeUnverifiedPass(rawDkim),
          dmarc: downgradeUnverifiedPass(rawDmarc), dmarcFromDomain: headerFrom, raw: trimmed,
        };
      } else {
        // Shape B: an Authentication-Results value string. RT-01 CRITICAL: this branch used to
        // return the verdict verbatim with NO authserv-id check at all. Apply the identical rule
        // the header path always had.
        const p = parseAuthenticationResults(trimmed);
        if (p.authservId === expected) {
          fieldRawVerdict = { spf: p.spf, dkim: p.dkim, dmarc: p.dmarc };
          // RT2-02: a bare `dmarc=pass` with no SPF/DKIM/header.from is a three-token forgery,
          // not a provider stamp — downgrade it exactly like an unverifiable source, and say so.
          const complete = isCompleteDmarcPass(p);
          fieldReading = {
            spf: p.spf, dkim: p.dkim, dmarc: complete ? p.dmarc : downgradeUnverifiedPass(p.dmarc),
            dmarcFromDomain: p.dmarcFromDomain, raw: trimmed,
            incomplete: p.dmarc === 'pass' && !complete,
          };
        } else {
          rejectedRaw.push(trimmed);
        }
      }
    }

    // ---- 2. an Authentication-Results HEADER, and ONLY from our own authserv-id --------------
    // Header order is top-first, so the first match is the one added last — the one our own MX
    // would have stamped, IF it stamped one at all. Anything an attacker prepended sits below it
    // and, if it claims a foreign authserv-id, never enters this list.
    const candidates = headers.filter((h) => h.name.toLowerCase() === 'authentication-results');
    const mine = candidates.filter((h) => parseAuthenticationResults(h.value).authservId === expected);
    for (const h of candidates) if (!mine.includes(h)) rejectedRaw.push(h.value);
    const ambiguousHeader = mine.length > 1;

    let headerReading: Reading | null = null;
    // RT2-01: the header's PRE-downgrade verdicts — the agreement comparison in step 3 must
    // compare what the two sources actually SAID, not what this file already decided to trust.
    let headerRawVerdict: { spf: Verdict; dkim: Verdict; dmarc: Verdict } | null = null;
    if (mine.length > 0) {
      const chosen = mine[0]!;
      const p = parseAuthenticationResults(chosen.value);
      headerRawVerdict = { spf: p.spf, dkim: p.dkim, dmarc: p.dmarc };
      // RT-01 amendment: our authserv-id is Mailgun's own public, documented identifier — a
      // header claiming it is not proof our MX wrote it. A `pass` here is downgraded exactly
      // like the JSON shape; a `fail`/other verdict is kept (harmless — cannot grant anything).
      headerReading = {
        spf: downgradeUnverifiedPass(p.spf), dkim: downgradeUnverifiedPass(p.dkim),
        dmarc: downgradeUnverifiedPass(p.dmarc), dmarcFromDomain: p.dmarcFromDomain, raw: chosen.value,
      };
    }

    // ---- 3. combine -----------------------------------------------------------------------
    // The field is the preferred source (architecture §6.2 priority order); the header is read
    // for corroboration and as a fallback, but — per the amendment above — never to grant a
    // `pass` on its own. Two sources that disagree are worse than either alone (RT-01 item 4).
    //
    // RT2-01 (pass 2): "disagree" is judged on the PRE-downgrade verdicts. Comparing the
    // ALREADY-downgraded readings (as round 1 did) meant a byte-identical stamp reported in both
    // the field and the header — the RFC 8601-normal shape — read as a disagreement, because the
    // header side had already been forced to `unparseable` before the comparison ran. Two
    // sources reporting the SAME underlying result is corroboration; trust is still applied only
    // to the field (the one channel with a checkable authserv-id) once agreement is confirmed —
    // the header's own (downgraded) reading is never itself promoted to a `pass`.
    if (fieldReading && headerReading) {
      const agree = fieldRawVerdict && headerRawVerdict
        && fieldRawVerdict.spf === headerRawVerdict.spf
        && fieldRawVerdict.dkim === headerRawVerdict.dkim
        && fieldRawVerdict.dmarc === headerRawVerdict.dmarc;
      if (!agree) {
        return {
          spf: 'unparseable', dkim: 'unparseable', dmarc: 'unparseable', dmarcFromDomain: null,
          source: 'none', raw: `${fieldReading.raw}\n${headerReading.raw}`, ambiguous: true,
        };
      }
      return { ...fieldReading, source: 'field', ambiguous: ambiguousHeader };
    }
    if (fieldReading) return { ...fieldReading, source: 'field', ambiguous: false };
    if (headerReading) return { ...headerReading, source: 'header', ambiguous: ambiguousHeader };

    return absent(rejectedRaw.length > 0 ? rejectedRaw.join('\n') : null);
  } catch {
    // §6.2: "any exception thrown inside readAuthResults" is treated identically to a fail.
    return unparseable(null);
  }
}
