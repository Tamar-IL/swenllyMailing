/**
 * apps/api/src/adapters/fakes/recordingFetch.ts — a `fetch` that never touches the network: it records every request byte and
 * answers from a script. It is what the AI-2 canary injects into the REAL OpenAI adapter.
 */
export type RecordedRequest = { url: string; method: string; headers: Record<string, string>; body: string };
export type FetchReply = { status: number; body: unknown; headers?: Record<string, string> };
export type RecordingFetch = typeof fetch & { requests: RecordedRequest[]; replies: FetchReply[] };

export function createRecordingFetch(replies: FetchReply[] = []): RecordingFetch {
  const rf = (async (input: unknown, init?: RequestInit): Promise<Response> => {
    const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : (input as Request).url;
    const headers: Record<string, string> = {};
    new Headers(init?.headers).forEach((v, k) => { headers[k] = v; });
    const body = init?.body == null ? '' : typeof init.body === 'string' ? init.body : Buffer.from(init.body as ArrayBuffer).toString('utf8');
    rf.requests.push({ url, method: init?.method ?? 'GET', headers, body });
    const r = rf.replies.shift() ?? { status: 200, body: okBody('...') };
    return new Response(JSON.stringify(r.body), { status: r.status, headers: { 'content-type': 'application/json', ...r.headers } });
  }) as RecordingFetch;
  rf.requests = []; rf.replies = replies;
  return rf;
}

/** A minimal successful Responses body. */
export function okBody(text: string, usage: Record<string, unknown> = {}): unknown {
  return {
    id: 'resp_fake', object: 'response', status: 'completed', model: 'gpt-6.2-sol',
    output: [{ type: 'message', id: 'msg_1', role: 'assistant', status: 'completed', content: [{ type: 'output_text', text, annotations: [] }] }],
    usage: { input_tokens: 1000, output_tokens: 50, input_tokens_details: { cached_tokens: 0 }, output_tokens_details: { reasoning_tokens: 0 }, ...usage },
  };
}
