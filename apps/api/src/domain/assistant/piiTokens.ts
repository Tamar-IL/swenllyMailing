/**
 * apps/api/src/domain/assistant/piiTokens.ts — OwnerAuthoredText at the tool boundary (INV-AI-2, doc 20 section 6.5.2).
 *
 * Text the owner wrote (a draft, a template) can contain contact details. Before it goes into a tool result it is tokenised:
 * each email, phone and long digit run becomes `⟦כתובת n⟧`, `⟦טלפון n⟧` or `⟦מספר n⟧`, numbered by order of appearance. The map
 * is NEVER stored or sent: it is re-derived from the stored text at the version the model edited (`based_on_version`), and
 * `restore` puts the values back when the model writes the text back. Anything the model writes that still looks like a
 * contact detail, or any placeholder it drops, invents or repeats, is refused: the model cannot move or create a contact.
 */
import { detectPii } from './piiDetect.ts';
import type { PiiKind } from './piiDetect.ts';

const LABEL: Record<PiiKind, string> = { email: 'כתובת', phone: 'טלפון', id: 'מספר', card: 'מספר' };
const TOKEN = /⟦(?:כתובת|טלפון|מספר) (\d+)⟧/g;

export type TokenMap = ReadonlyMap<string, string>;
export type Tokenised = { text: string; map: TokenMap };

export function tokenise(text: string): Tokenised {
  const spans = detectPii(text);
  const map = new Map<string, string>();
  const counts: Record<string, number> = {};
  let out = ''; let at = 0;
  for (const s of spans) {
    if (s.start < at) continue;
    const label = LABEL[s.kind];
    counts[label] = (counts[label] ?? 0) + 1;
    const token = `⟦${label} ${counts[label]}⟧`;
    map.set(token, text.slice(s.start, s.end));
    out += text.slice(at, s.start) + token; at = s.end;
  }
  return { text: out + text.slice(at), map };
}

export type RestoreResult = { ok: true; text: string } | { ok: false; code: 'contact_detail_in_text' | 'placeholder_changed' };

/** Puts the values back. `map` is the one re-derived from the stored text the model edited. */
export function restore(modelText: string, map: TokenMap): RestoreResult {
  const used: string[] = [];
  const stripped = modelText.replace(TOKEN, (m) => { used.push(m); return ' '; });
  if (detectPii(stripped).length > 0) return { ok: false, code: 'contact_detail_in_text' };
  const want = [...map.keys()].sort();
  if (used.length !== want.length || [...used].sort().some((t, i) => t !== want[i])) return { ok: false, code: 'placeholder_changed' };
  return { ok: true, text: modelText.replace(TOKEN, (m) => map.get(m) ?? m) };
}

/** For text with no stored original (a new draft): any contact detail or placeholder is refused. */
export function refuseContacts(modelText: string): RestoreResult {
  return restore(modelText, new Map());
}
