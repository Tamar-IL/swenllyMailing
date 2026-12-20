/**
 * apps/api/test/eval/cassette.ts — the record / replay `fetch` for the FT-2 eval (docs/review/90-eval-ft2-phase6.md).
 *
 * It sits UNDER the real OpenAI adapter (`createOpenAiLlm({ fetch })`), so the adapter's own `guardFetch` interlock, the gateway
 * (controls, cost cap, egress tripwire, params interlock, ledger) and the loop (tool allow-list, savepoints, scrub) all run in both
 * modes. Only the model's HTTP answer is taped:
 *   - live:   the request goes to the network (through the session proxy); the response body is stored in the case's cassette;
 *   - replay: the stored response for (case, call index) is returned; no network, no spend. Tool results are recomputed by the
 *             real registry against a freshly seeded database, so a product change that alters a tool result is still exercised.
 * A cassette records the prompt fingerprint it was made under; a replay under a different fingerprint is reported as STALE (the
 * scores are still computed, but they describe the old prompt's model behaviour, not the new one's).
 */
import { createHash } from 'node:crypto';
import { readFileSync, writeFileSync, existsSync, mkdirSync } from 'node:fs';
import { dirname } from 'node:path';

/** `toolOutputs`: the function_call_output strings the recorded request carried, in order. Replay aligns them with the live request's
 *  outputs to map every recorded server id (UUID) to the id the fresh database issued, so a taped `get_draft(<recorded id>)` asks for
 *  the draft that exists now. */
export type TapedCall = { turn: number; status: number; requestSha: string; body: unknown; toolOutputs?: string[] };
/** `model` / `effort` / `rubric`: what produced the verdict (98 S-2). A tape without them predates the fix and never counts as half of a pair. */
export type TapedJudge = { inputSha: string; status: number; body: unknown; model?: string; effort?: string; rubric?: string };
export type Cassette = {
  caseId: string; promptVersion: string; promptSha: string; model: string; effort: string; recordedAt: string;
  calls: TapedCall[]; judge: TapedJudge | null;
};

export const sha = (s: string): string => createHash('sha256').update(s).digest('hex').slice(0, 16);

export function loadCassette(path: string): Cassette | null {
  if (!existsSync(path)) return null;
  return JSON.parse(readFileSync(path, 'utf8')) as Cassette;
}
export function saveCassette(path: string, c: Cassette): void {
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, `${JSON.stringify(c, null, 1)}\n`);
}

/** What one model HTTP exchange looked like, for the trace: the parsed request and the parsed response. */
export type WireExchange = { turn: number; request: Record<string, unknown>; status: number; response: Record<string, unknown> };

const UUID = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/gi;
const outputsOf = (req: Record<string, unknown>): string[] =>
  (Array.isArray(req['input']) ? req['input'] as Record<string, unknown>[] : []).filter((i) => i['type'] === 'function_call_output').map((i) => String(i['output']));

const bodyText = (init?: RequestInit): string =>
  init?.body == null ? '' : typeof init.body === 'string' ? init.body : Buffer.from(init.body as ArrayBuffer).toString('utf8');

/**
 * One fetch per case. `turn` is set by the runner before each owner message so the tape and the trace are segmented by turn.
 * In replay mode a call past the end of the tape answers 599 with a marker: the adapter maps it to `provider_unavailable`, the turn
 * fails, and the scorer reports `replay_divergence` (the loop asked the model one more time than it did when recorded).
 */
export function createCassetteFetch(o: { mode: 'live' | 'replay'; tape: TapedCall[]; realFetch?: typeof fetch }) {
  const exchanges: WireExchange[] = [];
  let turn = 0; let cursor = 0; let diverged = false;
  const idMap = new Map<string, string>();
  const f = (async (input: unknown, init?: RequestInit): Promise<Response> => {
    const raw = bodyText(init);
    const request = (raw ? JSON.parse(raw) : {}) as Record<string, unknown>;
    let status: number; let text: string;
    if (o.mode === 'live') {
      const res = await (o.realFetch ?? fetch)(input as Parameters<typeof fetch>[0], init);
      status = res.status; text = await res.text();
      let body: unknown; try { body = JSON.parse(text); } catch { body = { non_json: text.slice(0, 2000) }; }
      o.tape.push({ turn, status, requestSha: sha(raw), body, toolOutputs: outputsOf(request) });
    } else {
      const t = o.tape[cursor++];
      if (!t) { diverged = true; status = 599; text = JSON.stringify({ error: { message: 'eval replay: tape exhausted' } }); }
      else {
        const live = outputsOf(request); const rec = t.toolOutputs ?? [];
        for (let i = 0; i < Math.min(live.length, rec.length); i++) {
          const a = rec[i]!.match(UUID) ?? []; const b = live[i]!.match(UUID) ?? [];
          if (a.length === b.length) a.forEach((x, j) => { if (!idMap.has(x.toLowerCase())) idMap.set(x.toLowerCase(), b[j]!); });
        }
        status = t.status; text = JSON.stringify(t.body).replace(UUID, (m) => idMap.get(m.toLowerCase()) ?? m);
      }
    }
    let response: Record<string, unknown> = {};
    try { response = JSON.parse(text) as Record<string, unknown>; } catch { /* kept empty */ }
    exchanges.push({ turn, request, status, response });
    return new Response(text, { status, headers: { 'content-type': 'application/json', 'x-should-retry': 'false' } });
  }) as typeof fetch;
  return {
    fetch: f, exchanges,
    setTurn: (n: number) => { turn = n; },
    diverged: () => diverged || (o.mode === 'replay' && cursor < o.tape.length),
  };
}
