/**
 * apps/api/src/adapters/mailgun/verifySender.ts — we verify the sender OURSELVES, from the raw MIME.
 *
 * WHY. `authResults.ts` reads a verdict somebody else wrote. Live evidence (2026-12-23, EU region,
 * `docs/30-runbook.md` §2 step 4) settled what Mailgun really does:
 *   - it stamps an `Authentication-Results` HEADER, never the structured FIELD that file trusts;
 *   - it does NOT strip a sender's own forged `Authentication-Results`, even one carrying Mailgun's
 *     own authserv-id. Its genuine stamp is only listed FIRST.
 * "Trust the first one" would rest on Mailgun ALWAYS stamping, which it does not document and we
 * could not prove. An unverified assumption a control rests on is a blocker (CLAUDE.md §3), so no
 * header is trusted here at all: the DKIM signature is checked against the key in the signing
 * domain's DNS. Text a sender can type has no influence on the result.
 *
 * A `dmarc: 'pass'` from this file means ALL of:
 *   1. exactly one, syntactically valid `From:` with exactly one address;
 *   2. exactly one `To:`, at most one `Cc:`/`Subject:`, and the envelope recipient is named in a
 *      signed `To:`/`Cc:`. DKIM does not cover the envelope, so without this ANY signed mail a
 *      victim ever sent to an attacker could be replayed to `+subscribe@`;
 *   3. a DKIM signature that verifies in strict RFC 6376 mode, covers `From:` and the matched
 *      recipient header, covers the WHOLE body (no `l=`), and whose key is not in test mode;
 *   4. the DMARC record of the `From:` domain exists, and that signature aligns under it.
 *
 * STRICTER THAN DMARC, on purpose: SPF is not evaluated (it needs the connecting IP, which we only
 * have as header text), so mail that would pass on SPF alone is quarantined.
 *
 * Every other outcome, including any exception, a DNS failure and a timeout, is not a pass.
 */
import { Resolver } from 'node:dns/promises';
import { dkimVerify } from 'mailauth/lib/dkim/verify';
import { dmarc as evaluateDmarc } from 'mailauth/lib/dmarc';
import type { DNSResolver } from 'mailauth';
import type { AuthResults, Verdict } from '../../ports/types.ts';
import { parseAddress } from '../../lib/emailAddress.ts';

const MAX_SIGNATURES = 5;
const MIN_KEY_BITS = 1024;
/** Mailgun waits for our answer, so verification has a hard ceiling however slow a DNS server is. */
export const VERIFY_TIMEOUT_MS = 12_000;

export type VerifySenderInput = {
  mime: Buffer;
  /** The envelope recipient, as the provider reported it. */
  recipient: string;
  /** Addresses in the message's own To / Cc, as the MIME parser read them. */
  to: readonly string[];
  cc: readonly string[];
  /** Lowercased name of every header in the message, duplicates included. */
  headerNames: readonly string[];
};

export type VerifiedSender = { auth: AuthResults; from: string | null };

export function createDnsResolver(): DNSResolver {
  const resolver = new Resolver({ timeout: 3_000, tries: 2 });
  return async (domain, rrtype) => (await resolver.resolve(domain, rrtype)) as string[][];
}

/** `raw` is JSON of OUR findings: the diagnostics reader never takes an authserv-id out of JSON. */
function result(dkim: Verdict, dmarc: Verdict, domain: string | null, why: string): AuthResults {
  return {
    spf: 'absent', dkim, dmarc, dmarcFromDomain: domain, source: 'verified',
    raw: JSON.stringify({ checkedBy: 'swenlly', result: why }), ambiguous: false,
  };
}

const dmarcVerdict = (raw: string | undefined): Verdict => {
  if (raw === 'pass' || raw === 'fail' || raw === 'none') return raw;
  return 'unparseable';
};

async function verify(input: VerifySenderInput, resolver: DNSResolver): Promise<VerifiedSender> {
  const count = (name: string): number => input.headerNames.filter((n) => n === name).length;

  const checked = await dkimVerify(input.mime, {
    resolver, strict: true, minBitLength: MIN_KEY_BITS, maxSignatures: MAX_SIGNATURES,
  });

  // --- 1. one unambiguous author ----------------------------------------------------------
  const author = checked.headerFrom.length === 1 ? parseAddress(checked.headerFrom[0]) : null;
  if (checked.fromFields !== 1 || count('from') !== 1 || checked.fromSyntax !== 'valid' || !author) {
    return { auth: result('unparseable', 'unparseable', null, 'from_not_single_and_valid'), from: author?.address ?? null };
  }
  const refuse = (dkim: Verdict, dmarc: Verdict, why: string): VerifiedSender =>
    ({ auth: result(dkim, dmarc, author.domain, why), from: author.address });

  // --- 2. addressed to us, in a header the signature will have to cover -------------------
  if (count('to') > 1 || count('cc') > 1 || count('subject') > 1) {
    return refuse('unparseable', 'unparseable', 'duplicate_headers');
  }
  const wanted = input.recipient.trim().toLowerCase();
  const names = (list: readonly string[]): boolean => list.some((a) => a.trim().toLowerCase() === wanted);
  const boundBy = wanted === '' ? null : names(input.to) ? 'to' : names(input.cc) ? 'cc' : null;
  if (!boundBy) return refuse('unparseable', 'unparseable', 'recipient_not_in_to_or_cc');

  // --- 3. signatures that prove what we need them to prove --------------------------------
  const outcomes: string[] = [];
  const domains: string[] = [];
  for (const sig of checked.results) {
    const status = sig.status;
    if (status.result !== 'pass') { outcomes.push(status.result); continue; }
    const signed = new Set((sig.signingHeaders?.headers ?? [])
      .map((line) => line.slice(0, line.indexOf(':')).trim().toLowerCase()));
    if (status.testing) outcomes.push('test_key');
    else if (sig.canonBodyLengthLimited !== false) outcomes.push('partial_body');
    else if (!signed.has('from') || !signed.has(boundBy)) outcomes.push('headers_not_signed');
    else if (!sig.signingDomain) outcomes.push('no_domain');
    else { outcomes.push('pass'); domains.push(sig.signingDomain); }
  }
  if (domains.length === 0) {
    const dkim: Verdict = outcomes.every((o) => o === 'none') ? 'absent'
      : outcomes.includes('temperror') ? 'unparseable' : 'fail';
    return refuse(dkim, dkim, `no_usable_signature:${outcomes.join(',')}`);
  }

  // --- 4. the From domain's own policy, and alignment under it ----------------------------
  const policy = await evaluateDmarc({ headerFrom: [author.address], spfDomains: [], dkimDomains: domains.map((domain) => ({ domain })), resolver });
  const verdict = dmarcVerdict(policy ? policy.status.result : undefined);
  return refuse('pass', verdict, `dkim=${domains.join(',')};dmarc=${verdict}`);
}

/** Never throws, never hangs: a failure of any kind is `unparseable`, which the gate refuses. */
export async function verifySender(
  input: VerifySenderInput, resolver: DNSResolver, timeoutMs = VERIFY_TIMEOUT_MS,
): Promise<VerifiedSender> {
  let timer: NodeJS.Timeout | undefined;
  const expired = new Promise<VerifiedSender>((resolve) => {
    timer = setTimeout(() => resolve({ auth: result('unparseable', 'unparseable', null, 'timeout'), from: null }), timeoutMs);
  });
  try {
    return await Promise.race([verify(input, resolver), expired]);
  } catch {
    return { auth: result('unparseable', 'unparseable', null, 'verification_threw'), from: null };
  } finally {
    clearTimeout(timer);
  }
}
