/**
 * FT-2 Phase 5, visual spec 23 section 15.9 (X1, X3, X7): three small additive API contracts the assistant UI reads.
 *   X1  a diverted paste reads, in GET /conversation order: owner marker, then the import_review card, then the fixed reply
 *   X3  GET /api/assistant/config carries `messageMaxChars`
 *   X7  429 rate_limited carries `retryAfterSeconds` (body, flat) and a `Retry-After` header
 */
import { after, before, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { clusterIsUp } from '../helpers/db.ts';
import { createTenant, createTestApp, type TestApp, type TestTenant } from '../helpers/app.ts';
import { configureSender } from '../helpers/broadcast.ts';
import { api, signIn, type Session } from '../helpers/dashboard.ts';
import { manualClock, type ManualClock } from '../../src/lib/clock.ts';

type Msg = { seq: number; role: string; kind?: string; reply?: string; text?: string };

describe('FT-2 assistant API additions X1, X3, X7', () => {
  let t: TestApp; let clock: ManualClock; let shop: TestTenant; let s: Session;
  const settle = async (turnId: string) => {
    for (let i = 0; i < 400; i++) {
      const r = await api<{ status: string }>(t, s, 'GET', `/api/assistant/turns/${turnId}`);
      if (r.body.status !== 'running') return r.body;
      await new Promise((x) => setTimeout(x, 15));
    }
    throw new Error('still running');
  };
  before(async () => {
    assert.ok(clusterIsUp(), 'the PostgreSQL cluster must be running: bash scripts/db-up.sh');
    clock = manualClock('2026-12-19T09:00:00.000Z');
    t = await createTestApp({ label: 'ft2xc', clock, assistant: true, env: { ASSISTANT_TURNS_PER_HOUR: '2', ASSISTANT_OWNER_MESSAGE_MAX_CHARS: '1234' } });
    shop = await createTenant(t.db, 'xcshop');
    await configureSender(t.db, shop.id);
    s = await signIn(t, shop);
  });
  after(async () => { await t?.drop(); });

  it('X3: GET /api/assistant/config returns the configured messageMaxChars', async () => {
    const r = await api<{ available: boolean; messageMaxChars: number | null }>(t, s, 'GET', '/api/assistant/config');
    assert.equal(r.status, 200);
    assert.equal(r.body.messageMaxChars, 1234);
  });

  it('X1: a diverted paste is stored owner marker, then card, then the fixed reply (role assistant in the API)', async () => {
    const r = await api<{ turnId: string; diverted: boolean }>(t, s, 'POST', '/api/assistant/messages', { text: 'תוסיף:\nmoshe@seeded-recipient.example' });
    assert.equal(r.status, 200, JSON.stringify(r.body));
    assert.equal(r.body.diverted, true);
    await settle(r.body.turnId);
    const c = await api<{ messages: Msg[] }>(t, s, 'GET', '/api/assistant/conversation');
    const roles = c.body.messages.map((m) => m.role);
    assert.deepEqual(roles, ['owner', 'card', 'assistant'], JSON.stringify(c.body.messages));
    const seqs = c.body.messages.map((m) => m.seq);
    assert.deepEqual(seqs, [...seqs].sort((a, b) => a - b));
  });

  it('X7: the third turn in the hour is 429 with retryAfterSeconds and a Retry-After header, counted to the oldest turn ageing out', async () => {
    // One diverted turn already counts (X1 test). A second one fills the limit of 2; it started 10 minutes after the first.
    await clock.advance(10 * 60_000);
    const second = await api<{ turnId: string }>(t, s, 'POST', '/api/assistant/messages', { text: 'עוד אחד:\nrachel@seeded-recipient.example' });
    assert.equal(second.status, 200, JSON.stringify(second.body));
    await settle(second.body.turnId);
    await clock.advance(5 * 60_000);
    const res = await t.app.http.inject({ method: 'POST', url: '/api/assistant/messages', headers: { 'content-type': 'application/json', cookie: s.cookie, 'x-swenlly-csrf': s.csrfToken }, payload: JSON.stringify({ text: 'שלישית' }) });
    assert.equal(res.statusCode, 429, res.body);
    const body = JSON.parse(res.body) as { error: string; message: string; retryAfterSeconds: number };
    assert.equal(body.error, 'rate_limited');
    // The first turn is 15 minutes old: it ages out in 45 minutes.
    assert.equal(body.retryAfterSeconds, 45 * 60);
    assert.equal(res.headers['retry-after'], String(45 * 60));
    await clock.advance(45 * 60_000);
    const again = await api(t, s, 'POST', '/api/assistant/messages', { text: 'שלישית' });
    assert.notEqual(again.status, 429, 'after the wait it is accepted');
  });
});
