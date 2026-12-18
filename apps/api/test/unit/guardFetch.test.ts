/**
 * guardFetch (doc 20 section 6.1): the wire interlock lets through ONLY a POST to exactly `{baseURL}/responses` — no query string,
 * no fragment, no other path or host — with a body that passes `checkResponsesParams`. The URL cases were each shown to fail once
 * (the old check `url.split('?')[0] !== target` let a query string through).
 */
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { guardFetch, INTERLOCK_HEADER } from '../../src/adapters/openai/guardFetch.ts';
import { createRecordingFetch } from '../../src/adapters/fakes/recordingFetch.ts';

const BASE = 'https://api.openai.com/v1';
const BODY = JSON.stringify({ store: false, parallel_tool_calls: false, include: ['reasoning.encrypted_content'], model: 'm', input: [], tools: [] });
const send = async (url: string | URL, init: RequestInit = { method: 'POST', body: BODY }) => {
  const rf = createRecordingFetch(); const res = await guardFetch(BASE, rf)(url as string, init);
  return { res, sent: rf.requests.length };
};

describe('guardFetch: the exact URL', () => {
  it('the control: POST {baseURL}/responses with a clean body passes (a trailing slash on the base is tolerated)', async () => {
    assert.equal((await send(`${BASE}/responses`)).sent, 1);
    const rf = createRecordingFetch(); await guardFetch(`${BASE}/`, rf)(`${BASE}/responses`, { method: 'POST', body: BODY });
    assert.equal(rf.requests.length, 1);
  });
  it('81 L1: the request leaves with redirect:error, so a 3xx can never carry the guarded body to an unchecked URL', async () => {
    let seen: RequestInit | undefined;
    const inner = (async (_u: unknown, init?: RequestInit) => { seen = init; return new Response('{}'); }) as typeof fetch;
    await guardFetch(BASE, inner)(`${BASE}/responses`, { method: 'POST', body: BODY, redirect: 'follow' });
    assert.equal(seen?.redirect, 'error');
  });
  for (const [name, url] of [
    ['a query string', `${BASE}/responses?api-version=1`], ['an empty query string', `${BASE}/responses?`], ['a fragment', `${BASE}/responses#x`],
    ['a query and a fragment', `${BASE}/responses?a=b#c`], ['another path', `${BASE}/responses/resp_1`], ['another host', 'https://evil.example/v1/responses'],
    ['plain http', 'http://api.openai.com/v1/responses'], ['a userinfo prefix', 'https://api.openai.com@evil.example/v1/responses'],
  ] as const) {
    it(`refuses ${name}, sending nothing`, async () => {
      const { res, sent } = await send(url);
      assert.equal(sent, 0); assert.equal(res.status, 400); assert.equal(res.headers.get(INTERLOCK_HEADER), 'path');
    });
  }
  it('refuses a URL object with a query too', async () => {
    assert.equal((await send(new URL(`${BASE}/responses?x=1`))).sent, 0);
  });
  it('still refuses a non-POST and a body that fails the allow-list', async () => {
    assert.equal((await send(`${BASE}/responses`, { method: 'GET' })).res.headers.get(INTERLOCK_HEADER), 'method');
    assert.equal((await send(`${BASE}/responses`, { method: 'POST', body: JSON.stringify({ store: true }) })).sent, 0);
  });
});
