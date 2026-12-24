/**
 * apps/api/src/domain/assistant/piiTokens.ts — OwnerAuthoredText at the tool boundary (INV-AI-2, doc 20 section 6.5.2).
 *
 * Text the owner wrote (a draft, a template) can contain contact details. Before it goes into a tool result it is tokenised:
 * each email, phone and long digit run becomes `⟦כתובת n⟧`, `⟦טלפון n⟧` or `⟦מספר n⟧`, numbered by order of appearance. The map
 * is NEVER stored or sent: it is re-derived from the stored text at the version the model edited (`based_on_version`), and
 * `restore` puts the values back when the model writes the text back. Anything the model writes that still looks like a
 * contact detail, or any placeholder it drops, invents or repeats, is refused: the model cannot move or create a contact.
 *
 * One map per tool object (L-2, N16): `tokeniseFields` numbers the tokens across all the fields of the object in the order
 * given (subject, then body), so a token the model moves from one field to another restores to the right value. A literal
 * `⟦` or `⟧` in owner text would look like the start of a placeholder, so each one is itself replaced by a `⟦סימן n⟧` token
 * (restored byte for byte): the model never sees a bracket it did not receive from us, and no owner text can forge a token.
 */
import { detectPii } from './piiDetect.ts';
import type { PiiKind } from './piiDetect.ts';

const LABEL: Record<PiiKind | 'mark', string> = { email: 'כתובת', phone: 'טלפון', id: 'מספר', card: 'מספר', mark: 'סימן' };
const TOKEN = /⟦(?:כתובת|טלפון|מספר|סימן) (\d+)⟧/g;

export type TokenMap = ReadonlyMap<string, string>;
export type Tokenised = { text: string; map: TokenMap };
export type TokenisedFields<K extends string> = { fields: Record<K, string>; map: TokenMap };

type Cut = { kind: PiiKind | 'mark'; start: number; end: number };
const cutsOf = (text: string, marks: boolean): Cut[] => {
  const cuts: Cut[] = [];
  let at = 0;
  for (const s of detectPii(text)) { if (s.start >= at) { cuts.push(s); at = s.end; } }
  // Literal brackets outside a detected span become tokens of their own (first round only: later rounds see our own tokens).
  if (marks) {
    // `cuts` is sorted and disjoint, so one moving pointer answers "is this offset inside a cut" (linear; was quadratic, review 85 M1).
    const spans = cuts.slice(); let p = 0;
    for (let i = 0; i < text.length; i++) {
      const ch = text[i]!;
      if (ch !== '⟦' && ch !== '⟧') continue;
      while (p < spans.length && spans[p]!.end <= i) p++;
      if (!(p < spans.length && spans[p]!.start <= i)) cuts.push({ kind: 'mark', start: i, end: i + 1 });
    }
  }
  return cuts.sort((x, y) => x.start - y.start);
};

/** A cut never splits a token (a token has a space inside, a detector span may stop there): widen it to whole tokens, merge overlaps. */
const wholeTokens = (text: string, cuts: Cut[]): Cut[] => {
  const toks = [...text.matchAll(TOKEN)].map((m) => ({ a: m.index!, b: m.index! + m[0].length }));
  if (toks.length === 0) return cuts;
  // Tokens are sorted and disjoint, so the ones a cut overlaps are a contiguous block, found by binary search (a widened cut
  // can only grow to token edges, which no other token crosses, so one pass is enough).
  const firstEndingAfter = (x: number): number => { let lo = 0; let hi = toks.length; while (lo < hi) { const mid = (lo + hi) >> 1; if (toks[mid]!.b > x) hi = mid; else lo = mid + 1; } return lo; };
  const widened = cuts.map((c) => {
    const w = { ...c };
    for (let k = firstEndingAfter(c.start); k < toks.length && toks[k]!.a < c.end; k++) { w.start = Math.min(w.start, toks[k]!.a); w.end = Math.max(w.end, toks[k]!.b); }
    return w;
  });
  const merged: Cut[] = [];
  for (const c of widened.sort((x, y) => x.start - y.start)) {
    const last = merged[merged.length - 1];
    if (last && c.start < last.end) last.end = Math.max(last.end, c.end); else merged.push(c);
  }
  return merged;
};

/**
 * What touches a placeholder. `⟦כתובת 1⟧.evil.example` restores to somebody else's address and `9⟦טלפון 1⟧` to somebody else's
 * number, so a letter, digit or address character may stand right beside one only where the owner's own text had it. The same goes
 * for the fallback of a merge field, which only people without a name ever read. Hebrew letters before are a prefix (`ל⟦טלפון 1⟧`).
 */
type Edge = { before: string; after: string; fallback: boolean };
const BEFORE = /(?:[^\P{L}\u05D0-\u05EA]|[\p{N}@⟧])[.\-_%+]*$|[@%+_]$/u;
const AFTER = /^[.\-_%+]*[\p{L}\p{N}@⟦]/u;
const NEAR = 40;
function edgesOf(text: string): [string, Edge][] {
  return [...text.matchAll(TOKEN)].filter((m) => !m[0].startsWith(`⟦${LABEL.mark}`)).map((m) => {
    const left = text.slice(Math.max(0, m.index! - NEAR), m.index!), right = text.slice(m.index! + m[0].length, m.index! + m[0].length + NEAR);
    return [m[0], { before: BEFORE.exec(left)?.[0] ?? '', after: AFTER.exec(right)?.[0] ?? '', fallback: /\{[^{}\n]*\|[^{}\n]*$/.test(text.slice(Math.max(0, m.index! - 80), m.index!)) }];
  });
}
/** The edges the owner's text had, kept beside the map they belong to. */
const SOURCE_EDGES = new WeakMap<TokenMap, Map<string, Edge>>();

const MAX_ROUNDS = 6;

/**
 * Tokenises every field with ONE map and ONE numbering per label, in the key order of `fields`. Numbers follow first
 * appearance; a gap is possible (see below) and harmless, the numbering is deterministic for the same text.
 *
 * A placeholder can complete an address that the original text did not have ("a@(050-1234567" has no address; "a@⟦טלפון 1⟧"
 * does), so the field is tokenised again until it is clean. A later token that swallows an earlier one takes over its
 * original text and the earlier token leaves the map, so `restore` still gives back the exact original in one pass.
 */
export function tokeniseFields<K extends string>(fields: Record<K, string>): TokenisedFields<K> {
  const map = new Map<string, string>();
  const counts: Record<string, number> = {};
  const out = {} as Record<K, string>;
  const mint = (kind: PiiKind | 'mark', value: string): string => {
    const label = LABEL[kind];
    counts[label] = (counts[label] ?? 0) + 1;
    const token = `⟦${label} ${counts[label]}⟧`;
    map.set(token, value);
    return token;
  };
  for (const key of Object.keys(fields) as K[]) {
    let text = fields[key];
    const mine = new Set<string>();
    let clean = false;           // the last round found nothing (marks aside), so the text was just judged clean: no need to scan it again
    for (let round = 0; round < MAX_ROUNDS; round++) {
      const cuts = round === 0 ? cutsOf(text, true) : wholeTokens(text, cutsOf(text, false));
      if (cuts.length === 0) { clean = true; break; }
      let res = ''; let at = 0;
      for (const c of cuts) {
        const piece = text.slice(c.start, c.end);
        // Expand the earlier tokens this cut swallows back to their original text, and drop them from the map.
        const value = piece.replace(TOKEN, (t) => { const v = map.get(t); if (v === undefined || !mine.has(t)) return t; map.delete(t); mine.delete(t); return v; });
        const token = mint(c.kind, value);
        mine.add(token);
        res += text.slice(at, c.start) + token; at = c.end;
      }
      text = res + text.slice(at);
    }
    if (!clean && detectPii(text).length > 0) {      // fail safe: the whole field becomes one token
      for (const t of mine) map.delete(t);
      text = mint('id', fields[key]);
    }
    out[key] = text;
  }
  SOURCE_EDGES.set(map, new Map((Object.keys(out) as K[]).flatMap((k) => edgesOf(out[k]))));
  return { fields: out, map };
}

export function tokenise(text: string): Tokenised {
  const r = tokeniseFields({ text });
  return { text: r.fields.text, map: r.map };
}

export type RestoreCode = 'contact_detail_in_text' | 'placeholder_changed';
export type RestoreResult = { ok: true; text: string } | { ok: false; code: RestoreCode };
export type RestoreFieldsResult<K extends string> = { ok: true; fields: Record<K, string> } | { ok: false; code: RestoreCode };

/**
 * Puts the values back across all the fields. `map` is the one re-derived from the stored text the model edited.
 * The text is scanned with the placeholders IN PLACE (what the request would carry), so a clean tokenised text always passes.
 */
export function restoreFields<K extends string>(modelFields: Record<K, string>, map: TokenMap): RestoreFieldsResult<K> {
  const used: string[] = [];
  for (const key of Object.keys(modelFields) as K[]) {
    const text = modelFields[key];
    if (detectPii(text).length > 0) return { ok: false, code: 'contact_detail_in_text' };
    for (const m of text.matchAll(TOKEN)) used.push(m[0]);
    if (/[⟦⟧]/.test(text.replace(TOKEN, ''))) return { ok: false, code: 'placeholder_changed' };   // almost a placeholder: it would be stored as literal text
    for (const [token, e] of edgesOf(text)) {
      const was = SOURCE_EDGES.get(map)?.get(token);
      if ((e.before !== '' && e.before !== was?.before) || (e.after !== '' && e.after !== was?.after) || (e.fallback && !was?.fallback)) {
        return { ok: false, code: 'placeholder_changed' };
      }
    }
  }
  const want = [...map.keys()].sort();
  if (used.length !== want.length || [...used].sort().some((t, i) => t !== want[i])) return { ok: false, code: 'placeholder_changed' };
  const out = {} as Record<K, string>;
  for (const key of Object.keys(modelFields) as K[]) out[key] = modelFields[key].replace(TOKEN, (m) => map.get(m) ?? m);
  return { ok: true, fields: out };
}

/** Puts the values back. `map` is the one re-derived from the stored text the model edited. */
export function restore(modelText: string, map: TokenMap): RestoreResult {
  const r = restoreFields({ text: modelText }, map);
  return r.ok ? { ok: true, text: r.fields.text } : r;
}

/** For text with no stored original (a new draft): any contact detail or placeholder is refused. */
export function refuseContacts(modelText: string): RestoreResult {
  return restore(modelText, new Map());
}
