/**
 * apps/api/test/helpers/imports.ts — drive an FT-2 import through the REAL routes and jobs.
 *
 * Everything goes through the dashboard API with a signed-in owner session and the real worker; the
 * only thing a test seeds directly is the clock. The default test env turns IMPORT_COMMIT_ENABLED
 * on (non-production default), so a test that wants the flag OFF passes it explicitly.
 */
import type { TestApp, TestTenant } from './app.ts';
import { api, signIn, type Session } from './dashboard.ts';
import type { ManualClock } from '../../src/lib/clock.ts';

export type BatchView = {
  id: string; status: string; errorCode: string | null; rowCount: number; counts: Record<string, number>;
  mapping: unknown; headers: string[] | null; reviewDigest: string | null; suggestedMapping: unknown;
  progress: { invitesScheduled: number; invitesSent: number; confirmed: number; objections: number; bounces: number; estimatedFinishAt: string | null };
  haltReason: string | null; readyExpiresAt: string | null;
};

export const HOUR = 3_600_000;

export async function importOwner(t: TestApp, tenant: TestTenant): Promise<Session> { return signIn(t, tenant); }

export async function pasteBatch(t: TestApp, s: Session, emails: readonly string[]): Promise<BatchView> {
  const res = await api<BatchView>(t, s, 'POST', '/api/imports/paste', { text: emails.join('\n') });
  if (res.status !== 200) throw new Error(`paste failed ${res.status} ${JSON.stringify(res.body)}`);
  await t.app.worker.drain();
  return getBatch(t, s, res.body.id);
}

export async function getBatch(t: TestApp, s: Session, id: string): Promise<BatchView> {
  const res = await api<BatchView>(t, s, 'GET', `/api/imports/${id}`);
  if (res.status !== 200) throw new Error(`get failed ${res.status}`);
  return res.body;
}

export async function uploadCsv(t: TestApp, s: Session, bytes: Buffer, filename = 'list.csv') {
  const boundary = '----swenllytest';
  const head = Buffer.from(`--${boundary}\r\nContent-Disposition: form-data; name="file"; filename="${filename}"\r\nContent-Type: text/csv\r\n\r\n`);
  const tail = Buffer.from(`\r\n--${boundary}--\r\n`);
  const res = await t.app.http.inject({
    method: 'POST', url: '/api/imports',
    headers: { 'content-type': `multipart/form-data; boundary=${boundary}`, cookie: s.cookie, 'x-swenlly-csrf': s.csrfToken },
    payload: Buffer.concat([head, bytes, tail]),
  });
  let body: unknown = res.body; try { body = JSON.parse(res.body); } catch { /* keep text */ }
  return { status: res.statusCode, body: body as BatchView };
}

export async function mapEmailColumn(t: TestApp, s: Session, id: string, mapping: Record<string, unknown> = { email: 0 }): Promise<BatchView> {
  const res = await api<BatchView>(t, s, 'POST', `/api/imports/${id}/mapping`, { mapping });
  if (res.status !== 200) throw new Error(`mapping failed ${res.status} ${JSON.stringify(res.body)}`);
  return res.body;
}

export function readyBody(b: BatchView, over: Record<string, unknown> = {}): Record<string, unknown> {
  return { attest: true, consentBasis: 'paper_form', reviewDigest: b.reviewDigest, ...over };
}

/** paste -> map -> ready -> commit -> run the commit job. Returns the committed batch. */
export async function commitList(t: TestApp, s: Session, emails: readonly string[]): Promise<BatchView> {
  const staged = await pasteBatch(t, s, emails);
  const mapped = await mapEmailColumn(t, s, staged.id);
  const ready = await api<BatchView>(t, s, 'POST', `/api/imports/${staged.id}/ready`, readyBody(mapped));
  if (ready.status !== 200) throw new Error(`ready failed ${ready.status} ${JSON.stringify(ready.body)}`);
  const commit = await api<BatchView>(t, s, 'POST', `/api/imports/${staged.id}/commit`, { reviewDigest: ready.body.reviewDigest });
  if (commit.status !== 202) throw new Error(`commit failed ${commit.status} ${JSON.stringify(commit.body)}`);
  await t.app.worker.drain();
  return getBatch(t, s, staged.id);
}

/** Move past the first-wave hold and the daily pacing, sending every scheduled invite. */
export async function sendAllInvites(t: TestApp, days = 3): Promise<void> {
  const clock = t.clock as ManualClock;
  for (let d = 0; d < days; d++) { await clock.advance(25 * HOUR); await t.app.worker.drain(); }
}

export type JobSummary = { id: number; kind: string; template: string | null; state: string };
export const jobsAfter = (t: TestApp, afterId: number): Promise<JobSummary[]> =>
  t.db.withSystem(async (tx) => (await tx.query<JobSummary>(
    `SELECT id::int AS id, kind, payload->>'templateId' AS template, state::text AS state FROM jobs WHERE id > $1 ORDER BY id`, [afterId])).rows);
export const lastJobId = (t: TestApp): Promise<number> =>
  t.db.withSystem(async (tx) => Number((await tx.query<{ m: string }>(`SELECT COALESCE(max(id),0)::text AS m FROM jobs`)).rows[0]!.m));
