/**
 * apps/api/src/adapters/fakes/fakeSesOutbound.ts — the SES outbound adapter over a fake SES client.
 *
 * The REAL adapter (`adapters/ses/outbound.ts`) runs here, unmodified: MIME building, error
 * mapping, the configuration-set check, SNS verification and event parsing are all production
 * code. Only the thing that would touch the network is faked — `SesClientLike.send` (documented
 * SESv2 operation shapes) and the two fetches (certificate, SubscribeURL). That is stronger than a
 * second implementation of the port, and it is how the Brevo parser is shared with its fake taken
 * one step further: the fake cannot accept what the adapter cannot read, because it IS the adapter.
 *
 * Scenarios the tests drive, each a method rather than a string spec so a test says what it does:
 *   - `setConfigurationSet({...})`  — make the boot/send check fail (OPEN enabled, a tracking domain)
 *   - `failSends(n, errorName, …)`  — the next n sends throw an SDK-shaped error (pause, throttle)
 *   - `pauseAfter(n)`               — the account is paused after n accepted sends (R20-5)
 */
import { GetConfigurationSetCommand, GetConfigurationSetEventDestinationsCommand, SendEmailCommand } from '@aws-sdk/client-sesv2';
import type { DeliveryEvent, OutboundMailPort, OutboundMessage, RawRequest } from '../../ports/types.ts';
import type { Clock } from '../../lib/clock.ts';
import { RateLimitedError } from '../../lib/errors.ts';
import { createSesOutbound, type SesClientLike, type SesConfig } from '../ses/outbound.ts';
import { baseScenario, rngId, seededRng, type ProviderScenario, type Rng } from './scenarios.ts';
import { createFakeSns, sesEventJson, type FakeSns, type SesEventKind } from './fakeSns.ts';

export const FAKE_SES_REGION = 'eu-central-1';
export const FAKE_SES_TOPIC_ARN = 'arn:aws:sns:eu-central-1:123456789012:swenlly-ses-events';
export const FAKE_SES_CONFIGURATION_SET = 'swenlly-outbound';

type EventDestination = { Name?: string; Enabled?: boolean; MatchingEventTypes?: string[]; SnsDestination?: { TopicArn?: string } };

export type FakeConfigurationSet = {
  TrackingOptions?: { CustomRedirectDomain?: string };
  VdmOptions?: { DashboardOptions?: { EngagementMetrics?: string } };
  EventDestinations: EventDestination[];
};

/** An SDK-shaped error: what `@aws-sdk` throws is an `Error` with `name`, `message`, `$metadata`. */
export function awsError(name: string, message: string, httpStatusCode = 400): Error {
  return Object.assign(new Error(message), { name, $metadata: { httpStatusCode } });
}

export type FakeSesClient = SesClientLike & {
  /** Every accepted SendEmail: the input AND the decoded raw MIME. */
  sends: { input: Record<string, unknown>; raw: Buffer; messageId: string }[];
  commands: string[];
  configurationSet: FakeConfigurationSet;
  /** Scenario hook: runs before each SendEmail with the count accepted so far; may throw. */
  beforeSend?: (acceptedSoFar: number) => void;
};

export function createFakeSesClient(rng: Rng): FakeSesClient {
  const sends: FakeSesClient['sends'] = [];
  const commands: string[] = [];
  const state: FakeSesClient = {
    sends, commands,
    configurationSet: {
      EventDestinations: [{
        Name: 'sns', Enabled: true, SnsDestination: { TopicArn: FAKE_SES_TOPIC_ARN },
        MatchingEventTypes: ['BOUNCE', 'COMPLAINT', 'DELIVERY', 'REJECT', 'DELIVERY_DELAY'],
      }],
    },
    async send(command: unknown) {
      if (command instanceof GetConfigurationSetCommand) {
        commands.push('GetConfigurationSet');
        const { TrackingOptions, VdmOptions } = state.configurationSet;
        return { ConfigurationSetName: command.input.ConfigurationSetName, ...(TrackingOptions ? { TrackingOptions } : {}), ...(VdmOptions ? { VdmOptions } : {}) };
      }
      if (command instanceof GetConfigurationSetEventDestinationsCommand) {
        commands.push('GetConfigurationSetEventDestinations');
        return { EventDestinations: state.configurationSet.EventDestinations };
      }
      if (command instanceof SendEmailCommand) {
        commands.push('SendEmail');
        state.beforeSend?.(sends.length);
        const input = command.input as unknown as Record<string, unknown>;
        const data = (input['Content'] as { Raw?: { Data?: Uint8Array } } | undefined)?.Raw?.Data;
        if (!data) throw awsError('BadRequestException', 'only Content.Raw is accepted by this fake');
        const messageId = rngId(rng, '0100019');
        sends.push({ input, raw: Buffer.from(data), messageId });
        return { MessageId: messageId };
      }
      throw new Error(`fake SES client: unsupported command ${(command as { constructor: { name: string } }).constructor.name}`);
    },
  };
  return state;
}

export type SentMessage = OutboundMessage & { providerMessageId: string; sentAt: Date };

export type FakeSesOutbound = OutboundMailPort & {
  client: FakeSesClient;
  sns: FakeSns;
  sent: SentMessage[];
  to: (address: string) => SentMessage[];
  pendingEvents: () => DeliveryEvent[];
  drainEvents: () => DeliveryEvent[];
  /**
   * SNS wire bytes for events that share one type and one message (one SES notification), signed
   * so the real verifier accepts them. Throws on a mixed set — post each group separately.
   */
  encodeEvents: (events: readonly DeliveryEvent[]) => Buffer;
  /** Confirmation requests the adapter issued (the SubscribeURLs it fetched). */
  confirmations: string[];
  certFetches: () => number;
  setConfigurationSet: (patch: Partial<FakeConfigurationSet>) => void;
  /** The next `count` sends throw an SDK-shaped error. */
  failSends: (count: number, name: string, message?: string, status?: number) => void;
  /** After `n` accepted sends every further send throws `SendingPausedException` (R20-5). */
  pauseAfter: (n: number) => void;
  reset: () => void;
};

const EVENT_KIND: Partial<Record<DeliveryEvent['type'], SesEventKind>> = {
  delivered: 'Delivery', hard_bounce: 'Bounce', soft_bounce: 'Bounce', complaint: 'Complaint',
  blocked: 'Reject', deferred: 'DeliveryDelay',
};

export function createFakeSesOutbound(options: {
  clock: Clock; scenario?: ProviderScenario; seed?: string; platformMailDomain: string;
  region?: string; topicArn?: string; configurationSet?: string; maxSendRate?: number;
}): FakeSesOutbound {
  const scenario = options.scenario ?? baseScenario('fake');
  const rng = seededRng(options.seed ?? `${scenario.name}:ses`);
  const region = options.region ?? FAKE_SES_REGION;
  const topicArn = options.topicArn ?? FAKE_SES_TOPIC_ARN;
  const sns = createFakeSns({ region, topicArn });
  const client = createFakeSesClient(rng);
  const sent: SentMessage[] = [];
  const events: DeliveryEvent[] = [];
  const confirmations: string[] = [];
  let certFetches = 0;
  let failures: { left: number; name: string; message: string; status: number }[] = [];
  let pauseAt: number | null = null;
  let sentToday = 0;

  client.beforeSend = (accepted) => {
    if (pauseAt !== null && accepted >= pauseAt) throw awsError('SendingPausedException', 'Account sending is paused');
    const f = failures.find((x) => x.left > 0);
    if (f) { f.left--; throw awsError(f.name, f.message, f.status); }
  };

  const config: SesConfig = {
    region, configurationSet: options.configurationSet ?? FAKE_SES_CONFIGURATION_SET, snsTopicArn: topicArn,
    maxSendRate: options.maxSendRate ?? Number.POSITIVE_INFINITY,
    dailyBudget: scenario.outbound.dailyBudget, maxAttachmentBytes: scenario.outbound.maxAttachmentBytes,
    platformMailDomain: options.platformMailDomain, client,
    nowMs: () => options.clock.epochMs(), sleep: (ms) => options.clock.sleep(ms),
    fetchPem: async () => { certFetches++; return sns.pem; },
    confirmSubscription: async (url) => { confirmations.push(url); },
  };
  const real = createSesOutbound(config);

  return {
    ...real,
    provider: 'ses',
    client, sns, sent, confirmations,

    async send(msg: OutboundMessage) {
      if (sentToday >= scenario.outbound.dailyBudget) {
        // Same modelling as the Brevo fake: a quota is a rate limit, never a permanent failure.
        throw new RateLimitedError('ses', 60_000, { reason: 'daily send budget exhausted' });
      }
      const out = await real.send(msg);
      sentToday++;
      sent.push({ ...msg, providerMessageId: out.providerMessageId, sentAt: options.clock.now() });
      for (const type of scenario.outbound.eventsForSend) {
        events.push({
          providerEventId: `${rngId(rng, 'sns')}:${msg.to}`, type, email: msg.to,
          occurredAt: options.clock.now(), providerMessageId: out.providerMessageId,
          reason: type === 'hard_bounce' ? 'smtp; 550 5.1.1 user unknown' : null,
        });
      }
      return out;
    },

    to: (address) => sent.filter((m) => m.to.toLowerCase() === address.toLowerCase()),
    pendingEvents: () => [...events],
    drainEvents: () => events.splice(0, events.length),
    encodeEvents(list: readonly DeliveryEvent[]): Buffer {
      const first = list[0];
      if (!first) throw new Error('encodeEvents: no events');
      const kind = EVENT_KIND[first.type];
      if (!kind) throw new Error(`encodeEvents: SES has no wire form for ${first.type}`);
      if (list.some((e) => EVENT_KIND[e.type] !== kind || e.providerMessageId !== first.providerMessageId)) {
        throw new Error('encodeEvents: one SNS message carries one event kind for one message');
      }
      const suffix = `:${first.email}`;
      if (!first.providerEventId.endsWith(suffix)) throw new Error('encodeEvents: providerEventId is not <snsId>:<recipient>');
      return sns.notification(
        sesEventJson(kind, {
          messageId: first.providerMessageId ?? 'unknown', recipients: list.map((e) => e.email),
          timestamp: first.occurredAt.toISOString(), bounceType: first.type === 'soft_bounce' ? 'Transient' : 'Permanent',
        }),
        { messageId: first.providerEventId.slice(0, -suffix.length), timestamp: first.occurredAt.toISOString() });
    },
    certFetches: () => certFetches,
    setConfigurationSet(patch) { Object.assign(client.configurationSet, patch); },
    failSends(count, name, message = name, status = 400) { failures.push({ left: count, name, message, status }); },
    pauseAfter(n) { pauseAt = n; },
    reset() {
      sent.length = 0; events.length = 0; client.sends.length = 0; client.commands.length = 0; confirmations.length = 0;
      failures = []; pauseAt = null; sentToday = 0; certFetches = 0;
    },
    verifyEventSignature: (req: RawRequest) => real.verifyEventSignature(req),
  };
}
