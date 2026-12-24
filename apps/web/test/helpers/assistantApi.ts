/**
 * apps/web/test/helpers/assistantApi.ts — a scripted assistant backend for the Phase 5 DOM tests.
 * Every answer is checked against the real API's shape and enums (helpers/contract.ts), so a fixture
 * cannot invent a code or an effect the server never writes. Turn ids are fixed (`t1`..`t9`) because
 * `installFetch` routes by exact path.
 */
import type { Handler, Reply } from './dom.tsx';

export type FakeTurn = {
  status: 'running' | 'completed' | 'failed' | 'cancelled'; code: string | null; reply: string | null;
  events: { seq: number; kind: 'effect' | 'card' | 'notice' | 'error'; effect: string | null; refId: string | null; cardKind: string | null; code: string | null }[];
};
export type FakeMessage = Record<string, unknown> & { seq: number; role: string };

export type Fake = {
  config: { available: boolean; ownerEnabled: boolean; providerRetention: number; messageMaxChars: number | null };
  messages: FakeMessage[];
  runningTurnId: string | null;
  turns: Record<string, FakeTurn>;
  /** What the next POST /messages does. */
  onPost: (text: string) => Reply;
  posted: string[];
  cancelled: string[];
  routes: () => Record<string, Handler>;
};

export const ok = (json: unknown): Reply => ({ json });
export const err = (status: number, error: string, extra: Record<string, unknown> = {}): Reply => ({ status, json: { error, message: error, ...extra } });
export const turn = (over: Partial<FakeTurn> = {}): FakeTurn => ({ status: 'running', code: null, reply: null, events: [], ...over });

export function fakeAssistant(init: Partial<Pick<Fake, 'config' | 'messages' | 'runningTurnId'>> = {}): Fake {
  const f: Fake = {
    config: { available: true, ownerEnabled: true, providerRetention: 30, messageMaxChars: 2000 },
    messages: [], runningTurnId: null, turns: {}, posted: [], cancelled: [],
    onPost: () => ok({ turnId: 't1', diverted: false }),
    ...init,
    routes() {
      const r: Record<string, Handler> = {
        'GET /api/assistant/config': () => ok(f.config),
        'GET /api/assistant/conversation': () => ok({ messages: f.messages, runningTurnId: f.runningTurnId }),
        'POST /api/assistant/messages': (req) => { f.posted.push(String(req.body?.['text'])); return f.onPost(String(req.body?.['text'])); },
        'DELETE /api/assistant/conversation': () => { f.messages = []; return ok({ cleared: true }); },
        'PATCH /api/settings/assistant': (req) => { f.config.ownerEnabled = req.body?.['enabled'] === true; return ok({ ownerEnabled: f.config.ownerEnabled }); },
      };
      for (let i = 1; i <= 9; i += 1) {
        const id = `t${i}`;
        r[`GET /api/assistant/turns/${id}`] = (req) => {
          const t = f.turns[id]; if (!t) return err(404, 'not_found');
          const after = Number(new URL(`http://x${req.path}`).searchParams.get('after') ?? '0');
          return ok({ id, status: t.status, code: t.code, reply: t.reply, events: t.events.filter((e) => e.seq > after) });
        };
        r[`POST /api/assistant/turns/${id}/cancel`] = () => { f.cancelled.push(id); return ok({ cancelRequested: true }); };
      }
      return r;
    },
  };
  return f;
}

/** A complete `GET /api/setup` answer in the API's key set. */
export function setupBody(over: { lastMode?: 'assistant' | 'manual' | null; mode?: 'assistant' | 'manual'; steps?: Partial<Record<string, string>> } = {}) {
  const order = ['recipients', 'groups', 'template', 'test_email'];
  const steps = order.map((step) => ({
    step, status: over.steps?.[step] ?? 'not_started', count: 0, readyExpiresAt: null, expiredAt: null, savedCount: null, confirmedCount: null,
    latestName: null, activeSubscribers: null, openBatchId: null, held: null, confirmedTo: null, pendingTest: null,
  }));
  const done = steps.filter((s) => s.status === 'done' || s.status === 'skipped').length;
  const next = steps.find((s) => s.status !== 'done' && s.status !== 'skipped');
  return { setup: { steps, total: 4, completedCount: done, complete: done === 4, nextStep: next?.step ?? null, commitAvailable: true,
    mode: over.mode ?? 'assistant', lastMode: over.lastMode === undefined ? 'assistant' : over.lastMode } };
}
