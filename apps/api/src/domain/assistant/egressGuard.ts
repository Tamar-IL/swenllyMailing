/**
 * apps/api/src/domain/assistant/egressGuard.ts — the final tripwire before bytes leave (INV-AI-2, doc 20 section 6.6).
 *
 * Scans every string that would go in the request, except by CLOSED JSON path the ones that are provider-opaque or ours:
 * `encrypted_content`, item `id` / `call_id`, `prompt_cache_key`, `safety_identifier`. Unknown item types are scanned whole.
 * A hit blocks THIS request only (the caller records the turn as `egress_blocked`); it holds no state, so it can never leave
 * a conversation permanently blocked (coordinator decision 4).
 */
import { detectPii } from './piiDetect.ts';
import type { PiiKind } from './piiDetect.ts';
import type { ResponsesParams } from '../../ports/llm.ts';

const SKIP_KEYS = new Set(['encrypted_content', 'id', 'call_id', 'prompt_cache_key', 'safety_identifier']);
/** Item keys that hold the model identifier / role / type labels: short closed strings, no free text. */
const LABEL_KEYS = new Set(['type', 'role', 'model', 'status', 'name', 'effort', 'tool_choice', 'format']);

export type EgressHit = { kind: PiiKind; path: string };

function walk(v: unknown, path: string, out: EgressHit[]): void {
  if (typeof v === 'string') {
    const hits = detectPii(v);
    if (hits.length) out.push({ kind: hits[0]!.kind, path });
    return;
  }
  if (Array.isArray(v)) { v.forEach((x, i) => walk(x, `${path}[${i}]`, out)); return; }
  if (v && typeof v === 'object') {
    for (const [k, x] of Object.entries(v as Record<string, unknown>)) {
      if (SKIP_KEYS.has(k) && typeof x === 'string') continue;
      if (LABEL_KEYS.has(k) && typeof x === 'string' && x.length <= 80 && !x.includes('@')) continue;
      walk(x, `${path}.${k}`, out);
    }
  }
}

/** Hits found in the request; the paths name where, never the matched text. */
export function egressHits(params: ResponsesParams): EgressHit[] {
  const out: EgressHit[] = [];
  walk(params.input, 'input', out);
  walk(params.tools, 'tools', out);
  return out;
}

const REDACT_LABEL: Record<PiiKind, string> = { email: 'כתובת', phone: 'טלפון', id: 'מספר מזהה', card: 'מספר כרטיס' };
export function redactText(text: string): string {
  let out = ''; let at = 0;
  for (const s of detectPii(text)) { if (s.start < at) continue; out += `${text.slice(at, s.start)}⟦${REDACT_LABEL[s.kind]}⟧`; at = s.end; }
  return out + text.slice(at);
}

/**
 * A model OUTPUT item is scrubbed once, BEFORE it is persisted (coordinator decision 4). Without this, a model that wrote a
 * contact-shaped string into a tool argument would be replayed on every later request and the tripwire would block every
 * future turn of the conversation. Scrubbed once, the stored history stays byte-stable and clean. `encrypted_content` and the
 * opaque ids are left exactly as the provider sent them.
 */
export function scrubItem<T>(v: T, key = ''): T {
  if (typeof v === 'string') return (SKIP_KEYS.has(key) ? v : redactText(v)) as T;
  if (Array.isArray(v)) return v.map((x) => scrubItem(x, key)) as T;
  if (v && typeof v === 'object') return Object.fromEntries(Object.entries(v as Record<string, unknown>).map(([k, x]) => [k, scrubItem(x, k)])) as T;
  return v;
}
