/**
 * apps/api/src/adapters/fakes/fakeOutbound.ts — the deterministic ESP.
 *
 * Records every accepted message so a test can assert on what a recipient actually received —
 * which is how AC-S1 ("sends a confirmation"), AC-S2 ("sends a welcome"), D6 ("send ONE
 * clarification mail") and AC-B3 (the footer and the RFC 8058 headers) are proved. `sent` is the
 * assertion surface.
 *
 * THE WEBHOOK HALF IS NOT STUBBED (Phase 4). `verifyEventSignature` really compares the shared
 * token in constant time, and `parseEvent` parses REAL BYTES with the REAL Brevo parser
 * (`parseBrevoEvents`) rather than handing back a pre-built object. Both choices exist because
 * the alternative would make the delivery route's rejection path untestable: a fake that answers
 * `{ok:true}` to everything means AC-B5's "an unsigned POST produces no action" is a claim nobody
 * ever checked. `encodeEvents` is how a test turns the events this fake would emit into the
 * payload the provider would POST.
 */
import type {
  DeliveryEvent, OutboundMailPort, OutboundMessage, RawRequest, SignatureResult,
} from '../../ports/types.ts';
import { PayloadTooLargeError, PermanentError, RateLimitedError, TransientError } from '../../lib/errors.ts';
import { encodeBrevoEvents, parseBrevoEvents } from '../brevo/outbound.ts';
import { baseScenario, rngId, seededRng, type ProviderScenario, type Rng } from './scenarios.ts';
import { timingSafeEqual } from 'node:crypto';
import type { Clock } from '../../lib/clock.ts';

export type SentMessage = OutboundMessage & { providerMessageId: string; sentAt: Date };

export type FakeOutboundMail = OutboundMailPort & {
  sent: SentMessage[];
  /** Messages sent to one address, oldest first. */
  to: (address: string) => SentMessage[];
  /** The delivery events the provider would emit for what has been sent so far. */
  pendingEvents: () => DeliveryEvent[];
  /** Take those events and clear them — what a test posts to the delivery webhook. */
  drainEvents: () => DeliveryEvent[];
  /** Encode events in the provider's wire shape, so a test posts bytes and not an object. */
  encodeEvents: (events: readonly DeliveryEvent[]) => Buffer;
  /** The token `verifyEventSignature` really checks. */
  webhookToken: string;
  reset: () => void;
};

export function createFakeOutbound(options: {
  clock: Clock; scenario?: ProviderScenario; seed?: string; webhookToken?: string | null;
}): FakeOutboundMail {
  const scenario = options.scenario ?? baseScenario('fake');
  const rng: Rng = seededRng(options.seed ?? `${scenario.name}:outbound`);
  const sent: SentMessage[] = [];
  const events: DeliveryEvent[] = [];
  const webhookToken = options.webhookToken ?? 'fake-brevo-webhook-token';
  let outageBudget = scenario.outbound.outageCalls;
  let sentToday = 0;

  return {
    provider: 'fake-outbound',

    async send(msg: OutboundMessage) {
      if (outageBudget > 0) { outageBudget--; throw new TransientError('fake-outbound', 'simulated outage'); }

      const attachmentBytes = (msg.attachments ?? []).reduce((n, a) => n + a.content.length, 0)
        + (msg.inlinePictures ?? []).reduce((n, p) => n + p.content.length, 0);
      // As a mail program would: a picture the HTML never shows, one shown but not carried, or one carried twice is a broken message.
      const shown = new Set([...(msg.htmlBody ?? '').matchAll(/src="cid:([^"]+)"/g)].map((m) => m[1]!));
      const carried = (msg.inlinePictures ?? []).map((p) => p.cid);
      if (shown.size !== carried.length || carried.some((c) => !shown.has(c))) throw new PermanentError('fake-outbound', 'the pictures shown and the pictures carried differ');
      if (attachmentBytes > scenario.outbound.maxAttachmentBytes) {
        throw new PayloadTooLargeError('fake-outbound', scenario.outbound.maxAttachmentBytes);
      }
      if (sentToday >= scenario.outbound.dailyBudget) {
        // A real ESP answers an over-quota request with 429, which the Brevo adapter maps to
        // `RateLimitedError`. Modelling it as a PERMANENT failure would train the send path to
        // mark a recipient dead over a quota that resets tomorrow — the opposite of F6's
        // "paced sending is a first-class state, not an error".
        throw new RateLimitedError('fake-outbound', 60_000, { reason: 'daily send budget exhausted' });
      }
      if (!msg.to.includes('@')) throw new PermanentError('fake-outbound', `not an address: ${msg.to}`);

      sentToday++;
      const providerMessageId = rngId(rng, 'brevo');
      sent.push({ ...msg, providerMessageId, sentAt: options.clock.now() });

      for (const type of scenario.outbound.eventsForSend) {
        events.push({
          providerEventId: rngId(rng, 'evt'),
          type,
          email: msg.to,
          occurredAt: options.clock.now(),
          providerMessageId,
          reason: type === 'hard_bounce' ? 'mailbox does not exist' : null,
        });
      }
      return { providerMessageId };
    },

    async verifyEventSignature(req: RawRequest): Promise<SignatureResult> {
      const header = req.headers['x-brevo-token'] ?? req.headers['x-sib-token'];
      const given = Array.isArray(header) ? header[0] : header;
      if (!given) return { ok: false, reason: 'missing_fields' };
      const a = Buffer.from(given);
      const b = Buffer.from(webhookToken);
      if (a.length !== b.length) return { ok: false, reason: 'mismatch' };
      return timingSafeEqual(a, b) ? { ok: true } : { ok: false, reason: 'mismatch' };
    },

    parseEvent(req: RawRequest): DeliveryEvent[] { return parseBrevoEvents(req.rawBody); },

    senderCapabilities() {
      return {
        maxAttachmentBytes: scenario.outbound.maxAttachmentBytes,
        dailyBudget: scenario.outbound.dailyBudget,
        inlinePictures: true,
      };
    },

    sent,
    to: (address: string) => sent.filter((m) => m.to.toLowerCase() === address.toLowerCase()),
    pendingEvents: () => [...events],
    drainEvents: () => events.splice(0, events.length),
    encodeEvents: encodeBrevoEvents,
    webhookToken,
    reset: () => { sent.length = 0; events.length = 0; sentToday = 0; outageBudget = scenario.outbound.outageCalls; },
  };
}
