/**
 * apps/api/test/helpers/automations.ts — a small business with automations, walked through the owner's routes and the worker's
 * own sweep, on a clock the test holds.
 */
import assert from 'node:assert/strict';
import { createTenant, createTestApp, type TestApp, type TestTenant } from './app.ts';
import { manualClock, type ManualClock } from '../../src/lib/clock.ts';
import { configureSender, subscribeAndConfirm } from './broadcast.ts';
import { api, signIn, type Session } from './dashboard.ts';
import { sweepAutomations, type AutomationStep, type AutomationView } from '../../src/domain/automations/service.ts';
import { writeValues } from '../../src/domain/people/fields.ts';
import type { FieldKind } from '../../src/domain/people/values.ts';

export const MIN = 60_000, HOUR = 60 * MIN, DAY = 24 * HOUR, D = 1440;
export type World = { t: TestApp; clock: ManualClock; shop: TestTenant; s: Session };
export type On = { ok: boolean; reason?: string; problems?: { stepId: string | null; code: string; through?: string[] }[]; automation: AutomationView };

/** A Tuesday morning, far from Shabbat unless a test goes there. */
export async function inWorld(label: string, fn: (w: World) => Promise<void>, start = '2026-11-10T09:00:00.000Z', env: Record<string, string> = {}): Promise<void> {
  const clock = manualClock(start), t = await createTestApp({ label, clock, env });
  try {
    const shop = await createTenant(t.db, 'shop'); await configureSender(t.db, shop.id);
    await fn({ t, clock, shop, s: await signIn(t, shop) });
  } finally { await t.drop(); }
}
export const sql = <T extends object>(w: World, q: string, p: unknown[] = []) => w.t.db.withTenant(w.shop.id, (tx) => tx.query<T>(q, p));
export const tick = async (w: World): Promise<void> => {
  await sweepAutomations(w.t.db, w.t.app.queue, w.clock.now(), { billingEnabled: false, restPause: true, onError: (_id, e) => { throw e; } });
  await w.t.app.worker.drain();
};
export const pass = async (w: World, ms: number): Promise<void> => { await w.clock.advance(ms); w.s = await signIn(w.t, w.shop, { email: `o${w.clock.now().getTime()}@shop.example` }); };
/** To that moment. The worker was awake on the way: after a long jump it also looks a day before, as it does every minute. */
export const until = async (w: World, iso: string): Promise<void> => {
  const left = (): number => Date.parse(iso) - w.clock.now().getTime(); assert.ok(left() > 0, iso);
  if (left() > 6 * DAY) { await pass(w, left() - DAY); await tick(w); }
  await pass(w, left()); await tick(w);
};
export const call = async (w: World, method: 'GET' | 'POST' | 'PATCH' | 'DELETE', url: string, body?: unknown) => { const r = await api<Record<string, unknown>>(w.t, w.s, method, url, body); assert.ok(r.status < 500, `${url}: ${JSON.stringify(r.body)}`); return r; };
export const ok = async <T,>(w: World, method: 'GET' | 'POST' | 'PATCH' | 'DELETE', url: string, body?: unknown): Promise<T> => { const r = await call(w, method, url, body); assert.equal(r.status, 200, JSON.stringify(r.body)); return r.body as T; };
export const error = async (w: World, method: 'POST' | 'PATCH' | 'DELETE', url: string, body?: unknown): Promise<string> => { const r = await call(w, method, url, body); assert.ok(r.status >= 400, JSON.stringify(r.body)); return r.body['error'] as string; };

export const make = async (w: World, trigger: object, name = 'סדרה'): Promise<AutomationView> => (await ok<{ automation: AutomationView }>(w, 'POST', '/api/automations', { name, trigger })).automation;
export const read = async (w: World, id: string): Promise<AutomationView> => (await ok<{ automation: AutomationView }>(w, 'GET', `/api/automations/${id}`)).automation;
export async function add(w: World, a: { id: string }, body: Record<string, unknown>): Promise<string> {
  const before = new Set((await read(w, a.id)).steps.map((s) => s.id));
  return (await ok<{ automation: AutomationView }>(w, 'POST', `/api/automations/${a.id}/steps`, body)).automation.steps.find((s) => !before.has(s.id))!.id;
}
export const message = (subject: string, delayMinutes: number, place: object = {}) => ({ kind: 'message', subject: `סדרה-${subject}`, delayMinutes, bodyText: `שלום, ${subject}`, ...place });
export const turnOn = async (w: World, id: string): Promise<On> => ok<On>(w, 'POST', `/api/automations/${id}/activate`, { reviewDigest: (await read(w, id)).reviewDigest, acknowledgeWarnings: true });
export const start = async (w: World, id: string): Promise<void> => { const r = await turnOn(w, id); assert.equal(r.ok, true, JSON.stringify(r)); await w.clock.advance(MIN); };
export const newGroup = async (w: World, name: string): Promise<string> => (await ok<{ group: { id: string } }>(w, 'POST', '/api/groups', { name })).group.id;
export const newField = async (w: World, name: string, kind: FieldKind): Promise<string> => (await ok<{ id: string }>(w, 'POST', '/api/subscriber-fields', { name, kind })).id;
export const setField = (w: World, fieldId: string, kind: FieldKind, subscriberId: string, value: string | null) =>
  w.t.db.withTenant(w.shop.id, (tx) => writeValues(tx, w.shop.id, [{ subscriberId, fieldId, kind, value }], w.clock.now()));
export const valueOf = async (w: World, field: string, id: string): Promise<string | null> => (await sql<{ v: string }>(w, `SELECT coalesce(value_text, value_num::text, value_date::text) AS v FROM subscriber_field_values WHERE field_id = $1 AND subscriber_id = $2`, [field, id])).rows[0]?.v ?? null;
export const join = (w: World, group: string, id: string) => sql(w, `INSERT INTO group_members (tenant_id, group_id, subscriber_id, source, added_at) VALUES ($1,$2,$3,'manual',$4) ON CONFLICT DO NOTHING`, [w.shop.id, group, id, w.clock.now()]);
export const unjoin = (w: World, group: string, id: string) => sql(w, `DELETE FROM group_members WHERE group_id = $1 AND subscriber_id = $2`, [group, id]);
export const inGroup = async (w: World, group: string): Promise<string[]> => (await sql<{ e: string }>(w, `SELECT split_part(s.email::text, '@', 1) AS e FROM group_members m JOIN subscribers s ON s.id = m.subscriber_id WHERE m.group_id = $1 ORDER BY 1`, [group])).rows.map((x) => x.e);
export const person = (w: World, name: string): Promise<string> => subscribeAndConfirm(w.t, w.shop, `${name}@reader.example`);
export const got = (w: World, name: string): string[] => w.t.outbound.to(`${name}@reader.example`).filter((m) => /סדרה-/.test(m.subject) && !String(m.tag ?? '').startsWith('dashboard')).map((m) => /סדרה-\S+/.exec(m.subject)![0].slice(5));
export const step = (a: AutomationView, id: string): AutomationStep => a.steps.find((s) => s.id === id)!;
export const reasons = async (w: World, id: string): Promise<string[]> => (await sql<{ r: string }>(w, `SELECT left_reason AS r FROM automation_runs WHERE automation_id = $1 AND status = 'left' ORDER BY started_at`, [id])).rows.map((x) => x.r);
