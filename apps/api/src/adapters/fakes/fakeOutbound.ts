/**
 * apps/api/src/adapters/fakes/fakeOutbound.ts — the deterministic ESP.
 *
 * Records every accepted message so a test can assert on what a recipient actually received —
 * which is how AC-S1 ("sends a confirmation"), AC-S2 ("sends a welcome") and D6 ("send ONE
 * clarification mail") are proved. `sent` is the assertion surface; nothing else here matters.
 */
import type {
  DeliveryEvent, OutboundMailPort, OutboundMessage, RawRequest, SignatureResult,
} from '../../ports/types.ts';
import { PayloadTooLargeError, PermanentError, TransientError } from '../../lib/errors.ts';
import { baseScenario, rngId, seededRng, type ProviderScenario, type Rng } from './scenarios.ts';
import type { Clock } from '../../lib/clock.ts';

export type SentMessage = OutboundMessage & { providerMessageId: string; sentAt: Date };

export type FakeOutboundMail = OutboundMailPort & {
  sent: SentMessage[];
  /** Messages sent to one address, oldest first. */
  to: (address: string) => SentMessage[];
  /** The delivery events the provider would emit for what has been sent so far. */
  pendingEvents: () => DeliveryEvent[];
  reset: () => void;
};

export function createFakeOutbound(options: {
  clock: Clock; scenario?: ProviderScenario; seed?: string;
}): FakeOutboundMail {
  const scenario = options.scenario ?? baseScenario('fake');
  const rng: Rng = seededRng(options.seed ?? `${scenario.name}:outbound`);
  const sent: SentMessage[] = [];
  const events: DeliveryEvent[] = [];
  let outageBudget = scenario.outbound.outageCalls;
  let sentToday = 0;

  return {
    provider: 'fake-outbound',

    async send(msg: OutboundMessage) {
      if (outageBudget > 0) { outageBudget--; throw new TransientError('fake-outbound', 'simulated outage'); }

      const attachmentBytes = (msg.attachments ?? []).reduce((n, a) => n + a.content.length, 0);
      if (attachmentBytes > scenario.outbound.maxAttachmentBytes) {
        throw new PayloadTooLargeError('fake-outbound', scenario.outbound.maxAttachmentBytes);
      }
      if (sentToday >= scenario.outbound.dailyBudget) {
        throw new PermanentError('fake-outbound', 'daily send budget exhausted');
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

    verifyEventSignature(_req: RawRequest): SignatureResult { return { ok: true }; },
    parseEvent(_req: RawRequest): DeliveryEvent[] { return events.splice(0, events.length); },
    senderCapabilities() {
      return {
        maxAttachmentBytes: scenario.outbound.maxAttachmentBytes,
        dailyBudget: scenario.outbound.dailyBudget,
      };
    },

    sent,
    to: (address: string) => sent.filter((m) => m.to.toLowerCase() === address.toLowerCase()),
    pendingEvents: () => [...events],
    reset: () => { sent.length = 0; events.length = 0; sentToday = 0; outageBudget = scenario.outbound.outageCalls; },
  };
}
