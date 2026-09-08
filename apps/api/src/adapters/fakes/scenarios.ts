/**
 * apps/api/src/adapters/fakes/scenarios.ts — the executable model of provider behaviour
 * (architecture §3.3).
 *
 * A `ProviderScenario` is a plain, serializable description of how the four external providers
 * behave for one test. Every fake is constructed from one of these plus a seeded PRNG, so a
 * test that passes passes every time and a failure reproduces from the scenario name alone. No
 * wall-clock, no `Math.random`, no network anywhere below this file.
 *
 * Every scenario named in the architecture's §3.3 table is implemented here. Missing one would
 * mean an acceptance criterion has no adversary.
 */
import type { DeliveryEventType, Verdict } from '../../ports/types.ts';

// ---------------------------------------------------------------------------------------------
// Seeded PRNG — mulberry32. Small, fast, and good enough for id generation. NOT for secrets.
// ---------------------------------------------------------------------------------------------
export type Rng = () => number;

export function seededRng(seed: string): Rng {
  let h = 2166136261 >>> 0;
  for (let i = 0; i < seed.length; i++) { h ^= seed.charCodeAt(i); h = Math.imul(h, 16777619) >>> 0; }
  let a = h;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

export const rngId = (rng: Rng, prefix: string): string =>
  `${prefix}-${Math.floor(rng() * 0xffffffff).toString(36)}${Math.floor(rng() * 0xffffffff).toString(36)}`;

// ---------------------------------------------------------------------------------------------
// Per-port scenario shapes
// ---------------------------------------------------------------------------------------------

export type InboundScenario = {
  /**
   * Where the auth evidence appears: the provider's structured field, an A-R header, nowhere, or
   * `'both'` — RT2-01/RT2-02 (pass 2): the RFC 8601-normal shape an MTA actually produces, a
   * HEADER stamped on the message AND Mailgun's structured FIELD carrying the identical value.
   * No fixture could express this before pass 2 — it is exactly the shape that broke the round-1
   * fix (see `authResults.ts`'s pass-2 amendment) and no regression could catch it without it.
   */
  authMode: 'field' | 'header' | 'both' | 'none';
  spf: Verdict;
  dkim: Verdict;
  dmarc: Verdict;
  /**
   * Add an attacker-written `Authentication-Results` header from a FOREIGN authserv-id claiming
   * `dmarc=pass`. The §6.2 authserv-id rule must ignore it entirely.
   */
  injectForeignAuthHeader: boolean;
  /** A second header claiming OUR authserv-id — the `ambiguous: true` case in §6.2. */
  duplicateOwnAuthHeader: boolean;
  signature: 'valid' | 'corrupt' | 'missing';
  /** Seconds added to the signed timestamp. 600 is the `staleTimestamp` scenario. */
  timestampSkewSeconds: number;
  /** Force a fixed nonce token so two deliveries collide — the `replayedToken` scenario. */
  fixedToken: string | null;
};

export type PrivateShareScenario = {
  /** `addViewer` succeeds this many times per external ref, then throws forever for that ref. */
  shareCap: number;
  /** Accept past the cap but record the grant as non-functional (`research/06 §6` risk probe). */
  silentPastCap: boolean;
  copyLatencyMs: number;
  copyFailsOnce: boolean;
  /** N calls throw `TransientError` before the port recovers. */
  outageCalls: number;
};

export type OutboundScenario = {
  maxAttachmentBytes: number;
  dailyBudget: number;
  /** Delivery events the fake emits for each accepted send, in order. */
  eventsForSend: DeliveryEventType[];
  outageCalls: number;
};

export type PublicLinkScenario = {
  /** Zoho returns 415 unless `Accept: application/vnd.api+json` (`research/05 §2`). */
  requireJsonApiAccept: boolean;
  outageCalls: number;
};

export type BlobScenario = { outageCalls: number };

export type ProviderScenario = {
  name: string;
  inbound: InboundScenario;
  privateShare: PrivateShareScenario;
  outbound: OutboundScenario;
  publicLink: PublicLinkScenario;
  blob: BlobScenario;
};

// ---------------------------------------------------------------------------------------------
// The baseline: everything works, everything authenticates.
// ---------------------------------------------------------------------------------------------

export const baseInbound: InboundScenario = {
  authMode: 'field', spf: 'pass', dkim: 'pass', dmarc: 'pass',
  injectForeignAuthHeader: false, duplicateOwnAuthHeader: false,
  signature: 'valid', timestampSkewSeconds: 0, fixedToken: null,
};

export const basePrivateShare: PrivateShareScenario = {
  shareCap: Number.POSITIVE_INFINITY, silentPastCap: false, copyLatencyMs: 0, copyFailsOnce: false, outageCalls: 0,
};

export const baseOutbound: OutboundScenario = {
  maxAttachmentBytes: 15_000_000, dailyBudget: 300, eventsForSend: ['delivered'], outageCalls: 0,
};

export const basePublicLink: PublicLinkScenario = { requireJsonApiAccept: true, outageCalls: 0 };
export const baseBlob: BlobScenario = { outageCalls: 0 };

export function baseScenario(name = 'default'): ProviderScenario {
  return {
    name,
    inbound: { ...baseInbound },
    privateShare: { ...basePrivateShare },
    outbound: { ...baseOutbound, eventsForSend: [...baseOutbound.eventsForSend] },
    publicLink: { ...basePublicLink },
    blob: { ...baseBlob },
  };
}

const withInbound = (name: string, patch: Partial<InboundScenario>): ProviderScenario => {
  const s = baseScenario(name);
  s.inbound = { ...s.inbound, ...patch };
  return s;
};

// ---------------------------------------------------------------------------------------------
// The named scenarios of §3.3. Each comment is the AC it exists to attack.
// ---------------------------------------------------------------------------------------------

export const scenarios = {
  /** normal happy path — AC-S1, AC-F2/F3 */
  dmarcPass: (): ProviderScenario => baseScenario('dmarcPass'),

  /** `dmarc=fail` in the structured field — AC-I2 */
  dmarcFail: (): ProviderScenario => withInbound('dmarcFail', { dmarc: 'fail', spf: 'fail', dkim: 'fail' }),

  /** the auth field is MISSING ENTIRELY — AC-I2, the fail-closed case a naive build gets wrong */
  dmarcAbsent: (): ProviderScenario => withInbound('dmarcAbsent', { authMode: 'none', spf: 'absent', dkim: 'absent', dmarc: 'absent' }),

  /** no structured field; one A-R header from OUR authserv-id — AC-I2 */
  dmarcHeaderOnly: (): ProviderScenario => withInbound('dmarcHeaderOnly', { authMode: 'header' }),

  /**
   * RT2-01/RT2-02 (pass 2): the RFC 8601-normal shape — Mailgun's structured FIELD and an
   * `Authentication-Results` HEADER both carry the identical stamp. The round-1 fix quarantined
   * every message shaped like this (RT2-01); no fixture before pass 2 could express it at all.
   */
  dmarcPassBoth: (): ProviderScenario => withInbound('dmarcPassBoth', { authMode: 'both' }),

  /**
   * The attack. An attacker-supplied `Authentication-Results: ...dmarc=pass` header carrying a
   * FOREIGN authserv-id, alongside a real fail from ours. The §6.2 rule must ignore the forged
   * header completely and quarantine the message. — AC-I2
   */
  dmarcHeaderInjected: (): ProviderScenario =>
    withInbound('dmarcHeaderInjected', { authMode: 'header', dmarc: 'fail', spf: 'fail', injectForeignAuthHeader: true }),

  /**
   * No evidence of our own at all, only the attacker's forged header. This is the harder half of
   * the same attack: with nothing to compare against, "ignore what is not ours" must still land
   * on `absent`, not on the attacker's `pass`.
   */
  dmarcHeaderInjectedOnly: (): ProviderScenario =>
    withInbound('dmarcHeaderInjectedOnly', { authMode: 'none', dmarc: 'absent', spf: 'absent', dkim: 'absent', injectForeignAuthHeader: true }),

  /** two headers claiming our authserv-id — §6.2 `ambiguous: true` */
  dmarcHeaderAmbiguous: (): ProviderScenario =>
    withInbound('dmarcHeaderAmbiguous', { authMode: 'header', duplicateOwnAuthHeader: true }),

  /** signature bytes flipped — AC-I3 */
  badSignature: (): ProviderScenario => withInbound('badSignature', { signature: 'corrupt' }),

  /** no signature fields at all — AC-I3 (an unsigned POST straight at the endpoint) */
  unsignedRequest: (): ProviderScenario => withInbound('unsignedRequest', { signature: 'missing' }),

  /** timestamp 10 minutes old — AC-I3 */
  staleTimestamp: (): ProviderScenario => withInbound('staleTimestamp', { timestampSkewSeconds: -600 }),

  /** identical (timestamp, token, signature) delivered twice — AC-I3 */
  replayedToken: (token = 'fixed-replay-token'): ProviderScenario =>
    withInbound('replayedToken', { fixedToken: token }),

  /** `addViewer` succeeds n times per ref, then throws ShareQuotaExceededError forever — AC-F5 */
  shareCap: (n: number): ProviderScenario => {
    const s = baseScenario(`shareCap:${n}`);
    s.privateShare = { ...s.privateShare, shareCap: n };
    return s;
  },

  /** accepts past n but the grant does not work — models the "silent degradation" unknown */
  shareCapSilent: (n: number): ProviderScenario => {
    const s = baseScenario(`shareCapSilent:${n}`);
    s.privateShare = { ...s.privateShare, shareCap: n, silentPastCap: true };
    return s;
  },

  /** rotation under latency — AC-F6 (widens the race window on purpose) */
  copySlow: (ms: number): ProviderScenario => {
    const s = baseScenario(`copySlow:${ms}`);
    s.privateShare = { ...s.privateShare, copyLatencyMs: ms };
    return s;
  },

  /** one transient copy failure then success — AC-F6 retry path */
  copyFailsOnce: (): ProviderScenario => {
    const s = baseScenario('copyFailsOnce');
    s.privateShare = { ...s.privateShare, copyFailsOnce: true };
    return s;
  },

  /** delivery-event webhooks — AC-B5 */
  bounceHard: (): ProviderScenario => {
    const s = baseScenario('bounceHard');
    s.outbound = { ...s.outbound, eventsForSend: ['hard_bounce'] };
    return s;
  },
  bounceSoft: (): ProviderScenario => {
    const s = baseScenario('bounceSoft');
    s.outbound = { ...s.outbound, eventsForSend: ['soft_bounce'] };
    return s;
  },
  complaint: (): ProviderScenario => {
    const s = baseScenario('complaint');
    s.outbound = { ...s.outbound, eventsForSend: ['delivered', 'complaint'] };
    return s;
  },

  /** PayloadTooLargeError at the provider's real limit — AC-F4 lane choice */
  attachmentTooLarge: (limitBytes: number): ProviderScenario => {
    const s = baseScenario(`attachmentTooLarge:${limitBytes}`);
    s.outbound = { ...s.outbound, maxAttachmentBytes: limitBytes };
    return s;
  },

  /** provider daily cap reached mid-broadcast — pacing */
  sendBudgetExhausted: (budget = 0): ProviderScenario => {
    const s = baseScenario(`sendBudgetExhausted:${budget}`);
    s.outbound = { ...s.outbound, dailyBudget: budget };
    return s;
  },

  /** 415 unless `Accept: application/vnd.api+json` — adapter contract (`research/05 §2`) */
  zohoRequiresJsonApiAccept: (): ProviderScenario => baseScenario('zohoRequiresJsonApiAccept'),

  /** TransientError for N calls then recovery — retry/backoff */
  providerOutage: (port: 'privateShare' | 'publicLink' | 'outbound' | 'blob', calls: number): ProviderScenario => {
    const s = baseScenario(`providerOutage:${port}:${calls}`);
    if (port === 'privateShare') s.privateShare = { ...s.privateShare, outageCalls: calls };
    if (port === 'publicLink') s.publicLink = { ...s.publicLink, outageCalls: calls };
    if (port === 'outbound') s.outbound = { ...s.outbound, outageCalls: calls };
    if (port === 'blob') s.blob = { ...s.blob, outageCalls: calls };
    return s;
  },
} as const;

export type ScenarioName = keyof typeof scenarios;

/**
 * Parse a `PROVIDER_SCENARIO` string such as `"dmarcFail,shareCap:3"` into one merged scenario.
 * Later entries win on the fields they set. Unknown names throw — a typo in a scenario must not
 * silently produce the happy path, which would look like a passing test.
 */
export function parseScenarioSpec(spec: string): ProviderScenario {
  const base = baseScenario(spec);
  const merged = baseScenario(spec);
  const sections = ['inbound', 'privateShare', 'outbound', 'publicLink', 'blob'] as const;

  for (const part of spec.split(',').map((p) => p.trim()).filter(Boolean)) {
    const [name, ...args] = part.split(':');
    const factory = (scenarios as Record<string, ((...a: never[]) => ProviderScenario) | undefined>)[name ?? ''];
    if (!factory) throw new Error(`unknown provider scenario: ${JSON.stringify(part)}`);
    const numeric = args.map((a) => (a !== '' && !Number.isNaN(Number(a)) ? Number(a) : a));
    const s = (factory as (...a: unknown[]) => ProviderScenario)(...numeric);
    // Copy only the sections this scenario actually changed, so `dmarcFail,shareCap:3` keeps
    // both halves instead of the last entry silently resetting the first to the happy path.
    for (const key of sections) {
      if (JSON.stringify(s[key]) !== JSON.stringify(base[key])) {
        (merged as Record<string, unknown>)[key] = s[key];
      }
    }
  }
  merged.name = spec;
  return merged;
}
