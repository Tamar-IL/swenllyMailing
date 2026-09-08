/**
 * apps/api/test/helpers/inbound.ts — deliver a message the way Mailgun would.
 *
 * `deliverInbound` builds a REAL signed multipart payload with the fake provider and POSTs it
 * through Fastify's `inject`, so every test that uses it exercises the actual raw-body capture,
 * the actual HMAC verification, the actual multipart reader and the actual auth-results rule.
 * Nothing about the security path is stubbed out — the fake only decides what the PROVIDER sends.
 */
import type { TestApp } from './app.ts';
import type { InboundSpec } from '../../src/adapters/fakes/fakeInbound.ts';
import type { RawRequest } from '../../src/ports/types.ts';

export type DeliverResult = { statusCode: number; body: unknown; request: RawRequest };

/** POST one payload. Does NOT drain the queue — the caller decides when the async half runs. */
export async function postInbound(t: TestApp, request: RawRequest, path?: string): Promise<DeliverResult> {
  const res = await t.app.http.inject({
    method: 'POST',
    url: path ?? t.app.inboundWebhookPath,
    headers: { 'content-type': request.contentType ?? 'application/octet-stream' },
    payload: request.rawBody,
  });
  let body: unknown = res.body;
  try { body = JSON.parse(res.body); } catch { /* a non-JSON body is fine for the assertions */ }
  return { statusCode: res.statusCode, body, request };
}

/** Build + POST + run the whole async pipeline. The one-liner most acceptance tests want. */
export async function deliverInbound(t: TestApp, spec: InboundSpec): Promise<DeliverResult> {
  const request = t.inbound.buildRequest(spec);
  const result = await postInbound(t, request);
  await t.app.worker.drain();
  return result;
}

/** Build + POST without draining, for tests about the synchronous half only (AC-I3). */
export async function deliverInboundRaw(t: TestApp, spec: InboundSpec): Promise<DeliverResult> {
  return postInbound(t, t.inbound.buildRequest(spec));
}
