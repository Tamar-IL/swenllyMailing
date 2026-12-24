/**
 * apps/api/src/domain/assistant/egressGuard.ts — the final tripwire before bytes leave (INV-AI-2, doc 20 section 6.6).
 *
 * Scans every string that would go in the request, except by CLOSED JSON path the ones that are provider-opaque or ours:
 * `encrypted_content`, item `id` / `call_id`, `prompt_cache_key`, `safety_identifier`. Unknown item types are scanned whole.
 * A hit blocks THIS request only (the caller records the turn as `egress_blocked`); the guard itself holds no state. Because every
 * request replays the stored history, a hit on stored content would repeat on every later request: the loop therefore archives that
 * conversation when it happens (loop.ts `finish(..., restart)`, review 82 M-4), and what is stored is scanned before it is written.
 */
import { detectPii, redactUntilClean, stripUnpaired } from './piiDetect.ts';
import type { PiiKind, PiiSpan } from './piiDetect.ts';
import type { ResponsesParams } from '../../ports/llm.ts';

/** Provider-opaque or ours: skipped by key, whatever they hold. */
const OPAQUE_KEYS = new Set(['encrypted_content', 'prompt_cache_key', 'safety_identifier']);
/**
 * `id` and `call_id` are skipped only while they still look like an identifier (review 84 N-5): 1 to 64 of letters, digits, `_`, `-`, and
 * either no detector hit, or the long opaque shape the provider issues (`msg_` / `rs_` / `fc_` followed by 24 to 56 letters or digits;
 * a 48-digit hex tail holds a run of 9 decimal digits about one time in five, so a bare "no hit" would block real turns). A phone
 * number or an address in an id position has no such prefix and tail, so it is scanned like any other text. Residual, accepted: a
 * contact hidden in the tail of a string of exactly that shape; the provider, not the model, issues these.
 */
const ID_KEYS = new Set(['id', 'call_id']);
const ID_SHAPE = /^[A-Za-z0-9_-]{1,64}$/;
const PROVIDER_ID_SHAPE = /^[a-z]{1,8}_[A-Za-z0-9]{24,56}$/;
const skippableId = (v: string): boolean => ID_SHAPE.test(v) && (PROVIDER_ID_SHAPE.test(v) || detectPii(v).length === 0);
const skipByKey = (k: string, v: unknown): boolean => typeof v === 'string' && (OPAQUE_KEYS.has(k) || (ID_KEYS.has(k) && skippableId(v)));
/**
 * Item keys that hold the model identifier / role / type labels: short closed strings, no free text. `name` is safe to skip because a
 * model-written `function_call.name` is redacted by `scrubItem` before persistence, so a replayed name never carries contact data.
 */
const LABEL_KEYS = new Set(['type', 'role', 'model', 'status', 'name', 'effort', 'tool_choice', 'format']);
/** A label is exempt only if it has the shape of an identifier (starts with a letter, no spaces or `@`, `%`, digits-first): a phone, or a spelled-out address, is not one. */
const LABEL_SHAPE = /^[A-Za-z][A-Za-z0-9_.:-]{0,79}$/;
/** Keys of the shape of an identifier cannot hold a contact detail (no digit-first, no space, no `@` or `%`): skip the scan. */
const PLAIN_KEY = /^[A-Za-z_][A-Za-z0-9_]{0,63}$/;
/** ...unless it carries 7 or more digits (`k0501234567`, `k050_123_4567`): 84 N-4. */
const digitCount = (k: string): number => { let n = 0; for (let i = 0; i < k.length; i++) { const c = k.charCodeAt(i); if (c >= 48 && c <= 57) n++; } return n; };
const keyHits = (k: string): PiiSpan[] => (PLAIN_KEY.test(k) && digitCount(k) < 7 ? [] : detectPii(k));
const isLabel = (x: string): boolean => LABEL_SHAPE.test(x) && detectPii(x).length === 0;

export type EgressHit = { kind: PiiKind; path: string };

/**
 * Server ids inside a tool's JSON (doc 20 section 6.6, addendum E: excluded by field path, never by loosening a detector).
 * A tool result's only free leaves are `Id` (a UUID), counts, closed enums and tokenised owner text (section 11). A random
 * UUID's hex groups often join into a 9-digit run (`…-9485-64961a…`) that the identity-number detector must still catch
 * everywhere else, so without this a turn would be blocked by chance. The exemption is closed three ways: only inside
 * `function_call_output.output` and `function_call.arguments`, only under a key named `id` or `*_id`, and only for a value
 * that is EXACTLY a canonical lowercase UUID. In model-written arguments the UUID must also be one the server itself issued
 * in a tool result of the same request, so a model cannot smuggle digits through an id-shaped string. Not JSON, another
 * key, or any other value shape: scanned whole, as before.
 */
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const ID_KEY = /^(?:id|[a-z][a-z_]*_id)$/;
type IdRule = (key: string, value: string) => boolean;
const isServerIdShape = (k: string, v: string): boolean => ID_KEY.test(k) && UUID.test(v);

const parseJson = (s: string): unknown => { try { return JSON.parse(s); } catch { return undefined; } };

/** Every UUID the server put under an id key of a tool result in this request: the only ids an argument may carry unscanned. */
export function issuedIds(input: unknown): Set<string> {
  const out = new Set<string>();
  const collect = (v: unknown, key: string): void => {
    if (typeof v === 'string') { if (isServerIdShape(key, v)) out.add(v); return; }
    if (Array.isArray(v)) { v.forEach((x) => collect(x, key)); return; }
    if (v && typeof v === 'object') for (const [k, x] of Object.entries(v as Record<string, unknown>)) collect(x, k);
  };
  if (Array.isArray(input)) {
    for (const it of input) {
      const o = it as Record<string, unknown>;
      if (o && o['type'] === 'function_call_output' && typeof o['output'] === 'string') collect(parseJson(o['output']), '');
    }
  }
  return out;
}

/** Which JSON-string field of this item may hold server ids, and the rule for them; null when the item has none. */
function idRuleFor(item: Record<string, unknown>, key: string, issued: ReadonlySet<string>): IdRule | null {
  if (item['type'] === 'function_call_output' && key === 'output') return isServerIdShape;
  if (item['type'] === 'function_call' && key === 'arguments') return (k, v) => isServerIdShape(k, v) && issued.has(v);
  return null;
}

/**
 * Audit paths (L-4): where a hit is, never what it is. An object key inside a model's JSON, or an unknown item's key, is model-controlled
 * and `audit_log.detail` would persist it, so a path names only a position: `[i]` for an array element, `.#n` for the n-th key of an
 * object. The few keys of OUR OWN request envelope (`PATH_KEYS`) keep their names so a path still reads (`input[3].content[0].text`).
 */
const PATH_KEYS = new Set(['input', 'tools', 'type', 'role', 'content', 'text', 'output', 'arguments', 'summary', 'name', 'description', 'parameters', 'properties', 'item']);
const seg = (k: string, n: number): string => (PATH_KEYS.has(k) ? `.${k}` : `.#${n}`);

/** Inside a tool's parsed JSON: EVERY string is scanned (no key exemptions at all) except a server id under `rule`. */
function walkJson(v: unknown, path: string, out: EgressHit[], rule: IdRule, key: string): void {
  if (typeof v === 'string') {
    if (rule(key, v)) return;
    const hits = detectPii(v);
    if (hits.length) out.push({ kind: hits[0]!.kind, path });
    return;
  }
  if (Array.isArray(v)) { v.forEach((x, i) => walkJson(x, `${path}[${i}]`, out, rule, key)); return; }
  if (v && typeof v === 'object') {
    Object.entries(v as Record<string, unknown>).forEach(([k, x], n) => {
      const kh = keyHits(k);
      if (kh.length) out.push({ kind: kh[0]!.kind, path: `${path}.#${n}` });   // a contact detail used as a JSON key
      walkJson(x, `${path}.#${n}`, out, rule, k);
    });
  }
}

function walk(v: unknown, path: string, out: EgressHit[], issued: ReadonlySet<string>): void {
  if (typeof v === 'string') {
    const hits = detectPii(v);
    if (hits.length) out.push({ kind: hits[0]!.kind, path });
    return;
  }
  if (Array.isArray(v)) { v.forEach((x, i) => walk(x, `${path}[${i}]`, out, issued)); return; }
  if (v && typeof v === 'object') {
    const o = v as Record<string, unknown>;
    Object.entries(o).forEach(([k, x], n) => {
      if (skipByKey(k, x)) return;
      if (LABEL_KEYS.has(k) && typeof x === 'string' && isLabel(x)) return;
      const kh = keyHits(k);
      const here = `${path}${seg(k, n)}`;
      if (kh.length) out.push({ kind: kh[0]!.kind, path: here });
      const rule = typeof x === 'string' ? idRuleFor(o, k, issued) : null;
      const parsed = rule ? parseJson(x as string) : undefined;
      if (rule && parsed !== null && typeof parsed === 'object') { walkJson(parsed, here, out, rule, ''); return; }
      walk(x, here, out, issued);
    });
  }
}

/**
 * What a tool result would carry to the model, judged by the SAME rule as the request tripwire (M-3): the JSON the loop will store as a
 * `function_call_output`, every string and key scanned, a server UUID exempt only under a closed id key. A tool result is the one place
 * model-visible text is produced by our own code, so a tool that forgot to tokenise a field is caught here, before the model or the
 * history sees it. Not an object (a bare string or number) is scanned whole.
 */
export function toolOutputHits(llm: unknown): EgressHit[] {
  const out: EgressHit[] = [];
  const text = JSON.stringify(llm) ?? '';
  const parsed = parseJson(text);
  if (parsed !== null && typeof parsed === 'object') walkJson(parsed, 'output', out, isServerIdShape, '');
  else walk(text, 'output', out, new Set());
  return out;
}

/** One history item (a context row) before it is stored: the request walk applied to that item alone. */
export function itemHits(item: unknown): EgressHit[] {
  const out: EgressHit[] = [];
  walk(item, 'item', out, new Set());
  return out;
}

/** Hits found in the request; the paths name where, never the matched text. */
export function egressHits(params: ResponsesParams): EgressHit[] {
  const out: EgressHit[] = [];
  const issued = issuedIds(params.input);
  walk(params.input, 'input', out, issued);
  walk(params.tools, 'tools', out, issued);
  return out;
}

/**
 * Characters that change what the owner SEES without being visible themselves (red team 91, RT91-03): the bidi embeddings, overrides and
 * isolates (U+202A-202E, U+2066-2069, U+061C), which can make `‮nigol/elpmaxe...` read as a familiar link or a number reversed;
 * and the invisible joiners that hide text from a reader or a filter (U+200B, U+2060-2064, U+206A-206F, U+FEFF, U+00AD, U+180E).
 * KEPT on purpose: U+200C / U+200D (needed by Persian, Indic scripts and emoji sequences) and U+200E / U+200F (LRM / RLM, which
 * correct punctuation in ordinary Hebrew text and cannot reorder a run on their own).
 */
const INVISIBLE = /[\u202a-\u202e\u2066-\u2069\u061c\u200b\u2060-\u2064\u206a-\u206f\ufeff\u00ad\u180e]/g;
/** Unicode "tag" characters are invisible to the owner and readable by a model: pasted text could carry instructions in them. */
export const seen = (text: string): string => text.replace(/[\u{E0000}-\u{E01EF}]/gu, '');
export const stripInvisible = (text: string): string => text.replace(INVISIBLE, '');

const REDACT_LABEL: Record<PiiKind, string> = { email: 'כתובת', phone: 'טלפון', id: 'מספר מזהה', card: 'מספר כרטיס' };
export function redactText(text: string): string {
  return redactUntilClean(stripInvisible(stripUnpaired(text)), (kind) => `⟦${REDACT_LABEL[kind]}⟧`);
}

/** An object key that holds a contact detail is redacted too (it is scanned by the tripwire). Ordinary keys are untouched. */
const redactKey = (k0: string): string => { const k = stripInvisible(stripUnpaired(k0)); return keyHits(k).length ? redactText(k) : k; };

/**
 * A model OUTPUT item is scrubbed once, BEFORE it is persisted (coordinator decision 4). Without this, a model that wrote a
 * contact-shaped string into a tool argument would be replayed on every later request and the tripwire would block every
 * future turn of the conversation. Scrubbed once, the stored history stays byte-stable and clean. `encrypted_content` and the
 * opaque ids are left exactly as the provider sent them, and so is a server-issued id in `function_call.arguments` (the same
 * closed rule as the tripwire; `issued` is `issuedIds` of the request the item answers). Arguments are rewritten only when a
 * redaction actually happened, so a clean call is stored byte for byte.
 */
export function scrubItem<T>(v: T, issued: ReadonlySet<string> = new Set(), key = ''): T {
  if (typeof v === 'string') return (skipByKey(key, v) ? v : redactText(v)) as T;
  if (Array.isArray(v)) return v.map((x) => scrubItem(x, issued, key)) as T;
  if (v && typeof v === 'object') {
    const o = v as Record<string, unknown>;
    return Object.fromEntries(Object.entries(o).map(([k0, x]) => {
      const k = redactKey(k0);
      const rule = typeof x === 'string' ? idRuleFor(o, k0, issued) : null;
      const parsed = rule ? parseJson(x as string) : undefined;
      if (rule && parsed !== null && typeof parsed === 'object') {
        let changed = false;
        const clean = (y: unknown, yk: string): unknown => {
          if (typeof y === 'string') { if (rule(yk, y)) return y; const r = redactText(y); if (r !== y) changed = true; return r; }
          if (Array.isArray(y)) return y.map((z) => clean(z, yk));
          if (y && typeof y === 'object') return Object.fromEntries(Object.entries(y as Record<string, unknown>).map(([kk, z]) => { const nk = redactKey(kk); if (nk !== kk) changed = true; return [nk, clean(z, kk)]; }));
          return y;
        };
        const c = clean(parsed, '');
        return [k, changed ? JSON.stringify(c) : x];
      }
      return [k, scrubItem(x, issued, k0)];
    })) as T;
  }
  return v;
}
