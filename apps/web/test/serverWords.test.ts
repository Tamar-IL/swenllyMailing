/**
 * Every answer the API can give that a screen might show, matched to the screen's own words (both languages hold the same
 * keys, `i18n.parity`). Found by reading the API's source, so a new refusal cannot reach an English screen unnoticed.
 */
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join, relative, resolve } from 'node:path';
import { lintWords } from '../src/i18n/en.ts';
import * as heForms from '../src/i18n/heForms.ts';
import * as enForms from '../src/i18n/enForms.ts';
import { serverLines } from '../src/i18n/message.he.ts';
import { shownReply } from '../src/lib/assistantLog.ts';
import * as fixed from '../../api/src/domain/assistant/prompt/fixedReplies.ts';
import { CONVERSATION_TOO_LONG_REPLY } from '../../api/src/domain/assistant/history.ts';
import { FORM_DESIGN_TEXT_HE } from '../../api/src/i18n/forms.he.ts';

const under = (dir: string): string[] => readdirSync(dir).flatMap((e) => {
  const full = join(dir, e);
  return statSync(full).isDirectory() ? under(full) : /\.tsx?$/.test(e) ? [full] : [];
});
const SRC = resolve(import.meta.dirname, '../src');
const API = resolve(import.meta.dirname, '../../api/src');
const web = under(SRC).map((f) => ({ file: relative(SRC, f), text: readFileSync(f, 'utf8') }));
const api = ['http', 'domain', 'lib'].flatMap((d) => under(join(API, d))).map((f) => readFileSync(f, 'utf8'));

/** A code as the API writes one: given to an error's constructor, or as the `error` / `code` of an answer. */
const CODE = /(?:HttpError\(\s*[^,()]+,\s*|\b[A-Z]\w*(?:Error|Refusal)\(\s*(?:\d{3},\s*)?|\brefuse\(\s*(?:\d{3},\s*)?)'([a-z]+(?:_[a-z0-9]+)*)'|\b(?:error|code): '([a-z]+(?:_[a-z0-9]+)+)'/g;
const codes = [...new Set(api.flatMap((s) => [...s.matchAll(CODE)].map((m) => (m[1] ?? m[2])!)))].sort();

/** Codes with no sentence of their own: the screen shows its own general one. Each says why that is enough. */
const GENERIC: Record<string, string> = {};
const because = (why: string, list: string): void => { for (const c of list.split(' ')) GENERIC[c] = why; };
because('a request no screen of ours builds: a broken or hand-made call',
  'action_invalid add_remove_overlap audience_invalid bulk_action_invalid digest_required form_invalid invalid_args invalid_ids invalid_request note_invalid part_invalid row_not_found not_excludable unknown_tool');
because('a stale page or a protection: reloading answers it', 'csrf_invalid csrf_missing placeholder_changed audience_group_not_found not_ready');
because('answered by status, not by code: the login screen appears', 'unauthorized');
because('not an answer: a provider’s name inside an error', 'canary gdrive');
because('a fault of ours, said as one', 'internal_error');
because('a damaged or unsupported import file: the upload says it could not be read', 'cell_too_large malformed_csv xlsx_invalid zip_encrypted zip_invalid zip_limit');
because('not offered by any screen while the feature is off', 'billing_disabled no_payment_method not_connected test_send_rate_limited');
because('a template rule the editor never lets through', 'template_is_designed contact_detail_in_text');

const named = (code: string): boolean => {
  const word = new RegExp(`(?<![A-Za-z0-9_])${code}(?![A-Za-z0-9_])`);
  return web.some((f) => word.test(f.text));
};

describe('what the server says, in the screen’s words', () => {
  it('finds the refusals the API can give', () => {
    assert.ok(codes.length > 200, `only ${codes.length} found`);
    for (const known of ['owner_only', 'not_found', 'form_name_taken', 'key_limit']) assert.ok(codes.includes(known), known);
  });

  it('has a sentence on the screen for every one, or says why the general one is enough', () => {
    assert.deepEqual(codes.filter((c) => !named(c) && !(c in GENERIC)), []);
  });

  it('lists no code that is gone or that has a sentence now', () => {
    assert.deepEqual(Object.keys(GENERIC).filter((c) => !codes.includes(c) || named(c)), []);
  });

  it('never shows the server’s own message', () => {
    // These read a message the screen itself made (a block's problem), or only test what the server's begins with.
    const own = new Set(['components/designer/BlockFields.tsx', 'components/designer/DesignEditor.tsx', 'components/sendModal.tsx', 'components/templateParts.tsx']);
    const found = web.filter((f) => !own.has(f.file) && /\b(?:err|error|e|x\.error|q\.error)\??\.message\b/.test(f.text)).map((f) => f.file);
    assert.deepEqual(found, []);
  });

  it('has English words for every filter rule, which the server writes in Hebrew', () => {
    const lint = readFileSync(join(API, 'domain/broadcast/filterLint.ts'), 'utf8');
    const union = lint.slice(lint.indexOf('export type LintRuleId'), lint.indexOf(';', lint.indexOf('export type LintRuleId')));
    const rules = [...union.matchAll(/'(L-\d+)'/g)].map((m) => m[1]!);
    assert.ok(rules.length >= 18);
    const detail = { fields: ['city'], samples: ['x'], unfinished: 2, kind: 'own', host: 'example.com', hosts: ['example.com'], limit: 1, size: 1, length: 80, n: 1, count: 1 };
    for (const rule of rules) {
      const words = lintWords({ rule, detail });
      assert.ok(words && words.what, rule);
      assert.doesNotMatch(`${words.what} ${words.why} ${words.fix}`, /[\u05D0-\u05EA]{2,}(?![^“]*”)/, rule);
    }
  });

  it('has its own name and description for every ready form design the server sends', () => {
    const server = Object.fromEntries(Object.entries(FORM_DESIGN_TEXT_HE).map(([id, d]) => [id, { name: d.name, about: d.about }]));
    assert.deepEqual(heForms.designs, server);
    assert.deepEqual(Object.keys(enForms.designs), Object.keys(server));
  });

  it('knows the chat lines the server writes itself, word for word', () => {
    assert.deepEqual(serverLines, {
      pasted: fixed.PASTE_DIVERSION_REPLY, number: fixed.PHONE_OR_ID_DIVERSION_REPLY, guard: fixed.REPLY_GUARD_REPLY,
      restarted: fixed.CONVERSATION_RESTARTED_REPLY, tooLong: CONVERSATION_TOO_LONG_REPLY,
    });
    assert.equal(shownReply(serverLines.guard), serverLines.guard);
  });
});
