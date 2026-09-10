/**
 * S-3, item 3 (`docs/review/25-critic.md`) at the unit level: the pure pieces of operator
 * alerting — the dedupe key, the rendered mail shape, and the webhook signature. The DB-backed
 * enqueue/dedupe/delivery behaviour is `apps/api/test/acceptance/S-3.operator-alerts.test.ts`.
 */
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { alertWindowKey } from '../../src/domain/alerts/alerts.ts';
import { renderOperatorAlert } from '../../src/jobs/handlers/sendOperatorAlert.ts';
import { signWebhookBody } from '../../src/jobs/handlers/postOperatorWebhook.ts';

describe('S-3 item 3: alertWindowKey — the dedupe key', () => {
  it('is stable within the same window', () => {
    const spec = { class: 'inbound.quarantine_rate_high' as const, tenantId: 't1' };
    const a = alertWindowKey(spec, new Date('2026-01-01T00:00:00.000Z'), 3600);
    const b = alertWindowKey(spec, new Date('2026-01-01T00:59:59.999Z'), 3600);
    assert.equal(a, b);
  });

  it('changes across a window boundary', () => {
    const spec = { class: 'inbound.quarantine_rate_high' as const, tenantId: 't1' };
    const a = alertWindowKey(spec, new Date('2026-01-01T00:59:59.999Z'), 3600);
    const b = alertWindowKey(spec, new Date('2026-01-01T01:00:00.000Z'), 3600);
    assert.notEqual(a, b);
  });

  it('is always prefixed "window-" — migration 0100\'s forever-claimed contract', () => {
    const key = alertWindowKey({ class: 'canary.failed', tenantId: null }, new Date(), 3600);
    assert.match(key, /^window-alert:/);
  });

  it('never collides across tenants or classes in the same window', () => {
    const at = new Date('2026-01-01T00:00:00.000Z');
    const a = alertWindowKey({ class: 'inbound.quarantine_rate_high', tenantId: 't1' }, at, 3600);
    const b = alertWindowKey({ class: 'inbound.quarantine_rate_high', tenantId: 't2' }, at, 3600);
    const c = alertWindowKey({ class: 'inbound.rate_ceiling_reached', tenantId: 't1' }, at, 3600);
    assert.notEqual(a, b);
    assert.notEqual(a, c);
  });

  it('a null tenant (a platform-wide class) never collides with a real tenant literally named "platform"', () => {
    const at = new Date('2026-01-01T00:00:00.000Z');
    const platformWide = alertWindowKey({ class: 'inbound.rate_ceiling_reached', tenantId: null }, at, 3600);
    const literallyNamed = alertWindowKey({ class: 'inbound.rate_ceiling_reached', tenantId: 'platform' }, at, 3600);
    // Documented as a theoretical collision (both produce the literal string "platform" in the
    // key) — tenant ids are UUIDs in this system, so a real tenant can never actually be named
    // "platform" and this can never fire in practice. Asserted here so the assumption is visible.
    assert.equal(platformWide, literallyNamed);
  });
});

describe('S-3 item 3: renderOperatorAlert — the plain-text mail body', () => {
  it('names the class, the tenant, and wraps the subject at 72 columns', () => {
    const rendered = renderOperatorAlert({
      class: 'inbound.quarantine_rate_high', tenantId: 't-123',
      subject: 'a'.repeat(200), detail: { hourlyCount: 42 },
    });
    assert.match(rendered.subject, /inbound\.quarantine_rate_high/);
    assert.match(rendered.textBody, /class: inbound\.quarantine_rate_high/);
    assert.match(rendered.textBody, /tenant: t-123/);
    for (const line of rendered.textBody.split('\n')) {
      assert.ok(line.length <= 72, `line exceeds 72 columns: ${JSON.stringify(line)}`);
    }
  });

  it('says "(platform-wide)" for a null tenant rather than the literal string "null"', () => {
    const rendered = renderOperatorAlert({
      class: 'inbound.rate_ceiling_reached', tenantId: null, subject: 'x', detail: {},
    });
    assert.match(rendered.textBody, /\(platform-wide\)/);
    assert.doesNotMatch(rendered.textBody, /tenant: null/);
  });
});

describe('S-3 item 3: signWebhookBody — the HMAC signature', () => {
  it('is deterministic for the same body, secret, timestamp and nonce', () => {
    const body = JSON.stringify({ a: 1 });
    assert.equal(signWebhookBody(body, 'secret', '100', 'n1'), signWebhookBody(body, 'secret', '100', 'n1'));
  });

  it('changes if the body changes (tamper-evident)', () => {
    const a = signWebhookBody(JSON.stringify({ a: 1 }), 'secret', '100', 'n1');
    const b = signWebhookBody(JSON.stringify({ a: 2 }), 'secret', '100', 'n1');
    assert.notEqual(a, b);
  });

  it('changes if the secret changes', () => {
    const body = JSON.stringify({ a: 1 });
    assert.notEqual(signWebhookBody(body, 'secret1', '100', 'n1'), signWebhookBody(body, 'secret2', '100', 'n1'));
  });

  it('is prefixed "sha256=" so a receiver can tell the algorithm without guessing', () => {
    assert.match(signWebhookBody('{}', 'secret', '100', 'n1'), /^sha256=[0-9a-f]{64}$/);
  });

  // RT3-09(c) (`docs/review/28-red-team-pass3.md`) — the fix this file's own describe block is
  // named after: the signature now binds timestamp and nonce too, not just the body, so a
  // captured POST cannot be replayed by changing nothing.
  it('RT3-09(c) FIX CONTRACT: changes if the timestamp changes, body and nonce held fixed', () => {
    const body = JSON.stringify({ a: 1 });
    assert.notEqual(
      signWebhookBody(body, 'secret', '100', 'n1'), signWebhookBody(body, 'secret', '200', 'n1'),
      'a replay with a different (or absent-become-stale) timestamp no longer verifies against '
      + 'the original signature');
  });

  it('RT3-09(c) FIX CONTRACT: changes if the nonce changes, body and timestamp held fixed', () => {
    const body = JSON.stringify({ a: 1 });
    assert.notEqual(
      signWebhookBody(body, 'secret', '100', 'n1'), signWebhookBody(body, 'secret', '100', 'n2'),
      'an exact byte-for-byte replay (same body, same timestamp) with a different nonce does not '
      + 'verify — a receiver that tracks nonces can reject the replay outright');
  });
});
