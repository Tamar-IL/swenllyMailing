/**
 * apps/api/src/adapters/fakes/fakeSns.ts — a signer that produces SNS envelopes the REAL verifier
 * (`adapters/ses/sns.ts`) accepts, so the SES webhook's rejection paths are testable rather than
 * claimed. Same discipline as `fakeInbound.ts`: the fake builds real bytes with a real signature,
 * and the production code verifies them.
 *
 * The key is a throwaway RSA pair generated once per process; `pem` is its PUBLIC half, which is
 * what the fake `fetchPem` hands the verifier (a bare public key, not an X.509 certificate — the
 * verifier's certificate-validity branch is covered separately with a real openssl-made cert).
 * Nothing here is a secret and none of it can sign for a real topic.
 */
import { createSign, generateKeyPairSync, type KeyObject } from 'node:crypto';
import { stringToSign, type SnsMessage } from '../ses/sns.ts';

let keys: { publicKey: KeyObject; privateKey: KeyObject } | null = null;
const testKeys = () => (keys ??= generateKeyPairSync('rsa', { modulusLength: 2048 }));

export type SesEventKind = 'Bounce' | 'Complaint' | 'Delivery' | 'Reject' | 'DeliveryDelay';

export type FakeSnsOptions = { region: string; topicArn: string };

export type FakeSns = {
  /** The public key PEM the fake `fetchPem` returns. */
  pem: string;
  certUrl: string;
  /** A signed `Notification` envelope around an SES event JSON string (or object). */
  notification(sesEvent: unknown, o?: { messageId?: string; version?: '1' | '2'; timestamp?: string }): Buffer;
  /** A signed `SubscriptionConfirmation`. */
  subscriptionConfirmation(o?: { messageId?: string; subscribeUrl?: string; topicArn?: string }): Buffer;
  /** The envelope as an object, signed — for tests that tamper before serialising. */
  signedObject(fields: Omit<SnsMessage, 'Signature' | 'SignatureVersion' | 'SigningCertURL'> & {
    SignatureVersion?: '1' | '2'; SigningCertURL?: string;
  }): SnsMessage;
};

export function createFakeSns(opts: FakeSnsOptions): FakeSns {
  const k = testKeys();
  const pem = k.publicKey.export({ type: 'spki', format: 'pem' }).toString();
  const certUrl = `https://sns.${opts.region}.amazonaws.com/SimpleNotificationService-fake0001.pem`;
  let counter = 0;

  const signedObject: FakeSns['signedObject'] = (fields) => {
    const version = fields.SignatureVersion ?? '2';
    const unsigned = { ...fields, SignatureVersion: version, SigningCertURL: fields.SigningCertURL ?? certUrl, Signature: '' } as SnsMessage;
    const signer = createSign(version === '2' ? 'RSA-SHA256' : 'RSA-SHA1');
    signer.update(stringToSign(unsigned), 'utf8');
    return { ...unsigned, Signature: signer.sign(k.privateKey, 'base64') };
  };

  return {
    pem, certUrl, signedObject,
    notification(sesEvent, o = {}) {
      const msg = signedObject({
        Type: 'Notification',
        MessageId: o.messageId ?? `00000000-0000-4000-8000-${String(++counter).padStart(12, '0')}`,
        TopicArn: opts.topicArn,
        Message: typeof sesEvent === 'string' ? sesEvent : JSON.stringify(sesEvent),
        Timestamp: o.timestamp ?? '2026-11-29T10:00:00.000Z',
        SignatureVersion: o.version ?? '2',
      });
      return Buffer.from(JSON.stringify(msg), 'utf8');
    },
    subscriptionConfirmation(o = {}) {
      const msg = signedObject({
        Type: 'SubscriptionConfirmation',
        MessageId: o.messageId ?? `00000000-0000-4000-9000-${String(++counter).padStart(12, '0')}`,
        TopicArn: o.topicArn ?? opts.topicArn,
        Message: 'You have chosen to subscribe to the topic. To confirm, visit the SubscribeURL.',
        Timestamp: '2026-11-29T10:00:00.000Z',
        Token: 'fake-token-0001',
        SubscribeURL: o.subscribeUrl
          ?? `https://sns.${opts.region}.amazonaws.com/?Action=ConfirmSubscription&TopicArn=${encodeURIComponent(opts.topicArn)}&Token=fake-token-0001`,
      });
      return Buffer.from(JSON.stringify(msg), 'utf8');
    },
  };
}

/** SES event-publishing JSON (the `Message` of a Notification), shaped per the documented examples. */
export function sesEventJson(
  kind: SesEventKind,
  o: { messageId: string; recipients: string[]; source?: string; timestamp?: string; bounceType?: 'Permanent' | 'Transient' | 'Undetermined';
    legacy?: boolean },
): Record<string, unknown> {
  const timestamp = o.timestamp ?? '2026-11-29T10:00:00.000Z';
  const mail = {
    timestamp, messageId: o.messageId, source: o.source ?? 'broadcast@mg.swenlly.test',
    sourceArn: 'arn:aws:ses:eu-central-1:123456789012:identity/mg.swenlly.test',
    sendingAccountId: '123456789012', destination: o.recipients,
  };
  const head = o.legacy ? { notificationType: kind } : { eventType: kind };
  switch (kind) {
    case 'Bounce':
      return { ...head, bounce: {
        bounceType: o.bounceType ?? 'Permanent', bounceSubType: o.bounceType === 'Transient' ? 'MailboxFull' : 'General',
        bouncedRecipients: o.recipients.map((emailAddress) => ({
          emailAddress, action: 'failed', status: '5.1.1', diagnosticCode: 'smtp; 550 5.1.1 user unknown',
        })),
        timestamp, feedbackId: 'fake-feedback-0001',
      }, mail };
    case 'Complaint':
      return { ...head, complaint: {
        complainedRecipients: o.recipients.map((emailAddress) => ({ emailAddress })),
        timestamp, feedbackId: 'fake-feedback-0002', complaintFeedbackType: 'abuse',
      }, mail };
    case 'Delivery':
      return { ...head, delivery: { timestamp, processingTimeMillis: 800, recipients: o.recipients, smtpResponse: '250 2.0.0 OK' }, mail };
    case 'Reject':
      return { ...head, reject: { reason: 'Bad content' }, mail };
    case 'DeliveryDelay':
      return { ...head, deliveryDelay: {
        timestamp, delayType: 'MailboxFull',
        delayedRecipients: o.recipients.map((emailAddress) => ({ emailAddress, status: '4.2.2', diagnosticCode: 'smtp; 452 mailbox full' })),
      }, mail };
  }
}
