/**
 * AS-05 (Low) — `SigningCertURL` may carry a query string or fragment, and the cache is keyed by the
 * whole string. Anyone holding the delivery path secret (it is stored at AWS, in the subscription)
 * can post bodies with the right (public) TopicArn, a junk signature and `…/x.pem?n=<i>`: each one
 * makes the server fetch from AWS BEFORE any signature is checked, bypasses the cache, and (cache
 * max 8, FIFO) evicts the genuine certificate. Real SNS certificate URLs never carry a query.
 * The validated string is also not the string fetched (`u.href` is never used).
 *
 * Copy to apps/api/test/unit/ to run. EXPECTED to FAIL today.
 */
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { createSnsVerifier, isAllowedSnsUrl, type SnsMessage } from '../../src/adapters/ses/sns.ts';
import { createFakeSns, sesEventJson } from '../../src/adapters/fakes/fakeSns.ts';

const REGION = 'eu-central-1';
const TOPIC = 'arn:aws:sns:eu-central-1:123456789012:swenlly-ses-events';

describe('AS-05: SigningCertURL is exactly a path on the SNS host', () => {
  it('a query string or fragment is refused', () => {
    const base = `https://sns.${REGION}.amazonaws.com/SimpleNotificationService-abc.pem`;
    assert.equal(isAllowedSnsUrl(base, REGION, { pemPath: true }), true);
    assert.equal(isAllowedSnsUrl(`${base}?n=1`, REGION, { pemPath: true }), false);
    assert.equal(isAllowedSnsUrl(`${base}#n`, REGION, { pemPath: true }), false);
  });

  it('N query variants cause no certificate fetch at all', async () => {
    const sns = createFakeSns({ region: REGION, topicArn: TOPIC });
    const fetched: string[] = [];
    const v = createSnsVerifier({
      region: REGION, topicArn: TOPIC, nowMs: () => 1_800_000_000_000,
      fetchPem: async (u) => { fetched.push(u); return sns.pem; }, confirmSubscription: async () => {},
    });
    const good = JSON.parse(sns.notification(sesEventJson('Bounce', { messageId: 'm', recipients: ['a@b.example'] })).toString()) as SnsMessage;
    for (let i = 0; i < 10; i++) {
      await v.verify(Buffer.from(JSON.stringify({ ...good, SigningCertURL: `${good.SigningCertURL}?n=${i}`, Signature: 'AAAA' })));
    }
    assert.equal(fetched.length, 0, `${fetched.length} unauthenticated requests became outbound fetches`);
  });
});
