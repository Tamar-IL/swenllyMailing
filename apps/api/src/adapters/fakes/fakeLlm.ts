/**
 * apps/api/src/adapters/fakes/fakeLlm.ts — the scripted model (`PROVIDER_LLM=fake`). Deterministic: each call pops the next
 * scripted step. Records every request so a test can assert on exactly what would have left the process.
 */
import { LlmError } from '../../ports/llm.ts';
import type { LlmPort, LlmResult, LlmUsage, ResponsesItem, ResponsesParams } from '../../ports/llm.ts';

export type FakeStep =
  | { kind: 'text'; text: string; usage?: Partial<LlmUsage> }
  | { kind: 'tool'; name: string; args: unknown; callId?: string; usage?: Partial<LlmUsage> }
  | { kind: 'raw'; output: readonly ResponsesItem[]; usage?: Partial<LlmUsage>; status?: LlmResult['status'] }
  | { kind: 'fail'; code: LlmError['code']; retryable?: boolean }
  | { kind: 'hang' };

export type FakeLlm = LlmPort & { script: FakeStep[]; requests: ResponsesParams[] };

const usageOf = (u?: Partial<LlmUsage>): LlmUsage => ({
  inputTokens: 1000, cachedTokens: 0, cacheWrite30mTokens: 0, cacheWrite12hTokens: 0, outputTokens: 50, reasoningTokens: 0, ...u,
});

export function createFakeLlm(script: FakeStep[] = []): FakeLlm {
  let n = 0;
  const fake: FakeLlm = {
    provider: 'fake', script, requests: [],
    async respond(params, { signal }): Promise<LlmResult> {
      fake.requests.push(structuredClone(params) as ResponsesParams);
      const step = fake.script.shift() ?? { kind: 'text', text: 'אין לי מה להוסיף.' } as FakeStep;
      n += 1;
      if (step.kind === 'fail') throw new LlmError(step.code, step.retryable ?? false);
      if (step.kind === 'hang') {
        await new Promise<never>((_, rej) => {
          if (signal.aborted) rej(new LlmError('cancelled'));
          signal.addEventListener('abort', () => rej(new LlmError('cancelled')), { once: true });
        });
      }
      if (signal.aborted) throw new LlmError('cancelled');
      if (step.kind === 'raw') return { output: step.output, usage: usageOf(step.usage), status: step.status ?? 'completed' };
      if (step.kind === 'tool') {
        return { status: 'completed', usage: usageOf(step.usage), output: [
          { type: 'function_call', call_id: step.callId ?? `call_fake_${n}`, name: step.name, arguments: JSON.stringify(step.args) },
        ] };
      }
      if (step.kind === 'text') {
        return { status: 'completed', usage: usageOf(step.usage), output: [
          { type: 'message', role: 'assistant', content: [{ type: 'output_text', text: step.text }] },
        ] };
      }
      throw new LlmError('provider_unavailable');
    },
  };
  return fake;
}
