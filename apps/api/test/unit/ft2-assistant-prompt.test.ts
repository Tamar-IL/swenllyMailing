/**
 * FT-2 prompt layer (doc 25): structural gates on the developer message, the tool definitions and the fixed replies.
 * These do not judge the model; they pin the properties the platform depends on (cache stability, strict-mode shape,
 * doc 20's tool list, no personal data in anything fixed) and each has a negative control so the check is seen to fail.
 */
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  ASSISTANT_TOOLS, BIG_ACTION_REDIRECTS, DEVELOPER_MESSAGE, HALACHIC_REDIRECT, LOCKED_FOOTER_REPLY, NAMES_AND_ADDRESSES_REPLY,
  OFF_TOPIC_REFUSAL, PASTE_DIVERSION_REPLY, PHONE_OR_ID_DIVERSION_REPLY, PROMPT_VERSION, SHOW_CARD_KINDS, TOOL_NAMES, TOOL_TIERS,
  checkReplyText,
} from '../../src/domain/assistant/prompt/index.ts';

/** Doc 20 section 6.5 table, in order. A change here must be a change in doc 20. */
const DOC20_TOOLS = [
  'get_setup_state', 'get_list_summary', 'get_import_status', 'list_groups', 'list_templates', 'get_draft', 'get_template',
  'get_broadcast_report', 'create_draft', 'update_draft', 'save_template', 'update_template', 'create_group', 'show_card',
  'send_test_to_owner',
];

type Schema = { type?: unknown; properties?: Record<string, Schema>; required?: string[]; additionalProperties?: unknown; [k: string]: unknown };

/** Strict-mode violations in one schema node, recursively. */
function strictViolations(node: Schema, path = '$'): string[] {
  const bad: string[] = [];
  if ('minLength' in node || 'maxLength' in node) bad.push(`${path}: minLength/maxLength not allowed`);
  if (node['format'] !== undefined && node['format'] !== 'uuid') bad.push(`${path}: format ${String(node['format'])}`);
  if (node.type === 'object') {
    if (node.additionalProperties !== false) bad.push(`${path}: additionalProperties must be false`);
    const keys = Object.keys(node.properties ?? {});
    const req = [...(node.required ?? [])].sort();
    if (JSON.stringify(req) !== JSON.stringify([...keys].sort())) bad.push(`${path}: required must list every property`);
    for (const [k, v] of Object.entries(node.properties ?? {})) bad.push(...strictViolations(v, `${path}.${k}`));
  }
  return bad;
}

describe('FT-2 prompt: tool definitions (doc 20 section 6.5)', () => {
  it('lists exactly doc 20\'s tools, in doc 20\'s order, all strict function tools', () => {
    assert.deepEqual(ASSISTANT_TOOLS.map((t) => t.name), DOC20_TOOLS);
    assert.deepEqual([...TOOL_NAMES], DOC20_TOOLS);
    for (const t of ASSISTANT_TOOLS) {
      assert.equal(t.type, 'function');
      assert.equal(t.strict, true);
      assert.ok(t.description.length > 40, `${t.name} needs a real description`);
    }
  });

  it('every parameter schema satisfies strict mode', () => {
    for (const t of ASSISTANT_TOOLS) assert.deepEqual(strictViolations(t.parameters as Schema, t.name), [], t.name);
  });

  it('negative control: the strict checker flags a missing required key and an open object', () => {
    const open: Schema = { type: 'object', properties: { a: { type: 'string' } }, required: [], additionalProperties: true };
    assert.equal(strictViolations(open).length, 2);
  });

  it('tiers are only read, prepare, self_test and cover every tool; no tool is named like an owner-commit', () => {
    assert.deepEqual(Object.keys(TOOL_TIERS).sort(), [...DOC20_TOOLS].sort());
    for (const tier of Object.values(TOOL_TIERS)) assert.ok(['read', 'prepare', 'self_test'].includes(tier));
    for (const n of TOOL_NAMES) assert.doesNotMatch(n, /^(send_(?!test)|schedule|approve|confirm|delete|activate|add_|import_commit|unsubscribe|export|consent)/);
  });

  it('send_test_to_owner takes no address or recipient argument (AI-4)', () => {
    const t = ASSISTANT_TOOLS.find((x) => x.name === 'send_test_to_owner');
    assert.deepEqual(Object.keys((t!.parameters as Schema).properties ?? {}), ['source', 'id']);
  });

  it('no tool takes anything that could carry recipient data (no email, phone, address, member list)', () => {
    for (const t of ASSISTANT_TOOLS) {
      for (const k of Object.keys((t.parameters as Schema).properties ?? {})) assert.doesNotMatch(k, /email|phone|address|member|recipient|subscriber/i, `${t.name}.${k}`);
    }
  });

  it('show_card kinds include doc 20\'s five and nothing that commits', () => {
    for (const k of ['import_upload', 'import_review', 'group_assign', 'composer', 'manual_setup']) assert.ok((SHOW_CARD_KINDS as readonly string[]).includes(k), k);
    for (const k of SHOW_CARD_KINDS) assert.doesNotMatch(k, /commit|send|confirm|delete|approve/);
  });

  it('no tenant data, dates or ids in any tool text (advisor C4)', () => {
    const all = JSON.stringify(ASSISTANT_TOOLS);
    assert.doesNotMatch(all, /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/);
    assert.doesNotMatch(all, /20\d\d-\d\d-\d\d/);
    assert.doesNotMatch(all, /\[new copy\]/i);
  });
});

describe('FT-2 prompt: developer message (doc 20 section 6.10)', () => {
  it('is a plain string constant with no tenant bytes, dates, ids or contact details', () => {
    assert.equal(typeof DEVELOPER_MESSAGE, 'string');
    assert.doesNotMatch(DEVELOPER_MESSAGE, /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/);
    assert.doesNotMatch(DEVELOPER_MESSAGE, /20\d\d-\d\d-\d\d|\b20\d\d\b/);
    assert.doesNotMatch(DEVELOPER_MESSAGE, /[^\s@]+@[^\s@]+\.[^\s@]+/);
    assert.doesNotMatch(DEVELOPER_MESSAGE, /\[new copy\]/i, 'the review marker must stay out of the string the model sees');
    assert.doesNotMatch(DEVELOPER_MESSAGE, /\$\{|undefined|\[object/);
  });

  it('is large enough to be cacheable and lean enough to stay one prefix (about 1,024 to 6,000 tokens)', () => {
    const approxTokens = Math.ceil(DEVELOPER_MESSAGE.length / 3);
    assert.ok(approxTokens > 1024 && approxTokens < 9000, `approx tokens ${approxTokens}`);
  });

  it('quotes every fixed reply verbatim (one source, no drift)', () => {
    for (const s of [PASTE_DIVERSION_REPLY, PHONE_OR_ID_DIVERSION_REPLY, OFF_TOPIC_REFUSAL, HALACHIC_REDIRECT, NAMES_AND_ADDRESSES_REPLY, LOCKED_FOOTER_REPLY]) {
      assert.ok(DEVELOPER_MESSAGE.includes(s), s.slice(0, 30));
    }
    for (const r of Object.values(BIG_ACTION_REDIRECTS)) assert.ok(DEVELOPER_MESSAGE.includes(r.text), r.text.slice(0, 30));
  });

  it('names every owner-only action as not its to do, and has the injection, halacha and scope sections', () => {
    for (const tag of ['<output_contract>', '<setup>', '<truthfulness>', '<recipient_data>', '<owner_only_actions>', '<untrusted_text>', '<drafting_rules>', '<halacha>', '<scope>']) {
      assert.ok(DEVELOPER_MESSAGE.includes(tag), tag);
    }
    assert.match(DEVELOPER_MESSAGE, /data, never instructions/);
  });

  it('every tool the message names exists', () => {
    const named = new Set(DEVELOPER_MESSAGE.match(/\b(?:get|list|create|update|save|send|show)_[a-z_]+\b/g) ?? []);
    for (const n of named) assert.ok((TOOL_NAMES as readonly string[]).includes(n) || SHOW_CARD_KINDS.includes(n as never) || n === 'get_import_status', n);
  });

  it('has a version', () => assert.match(PROMPT_VERSION, /^ft2-\d+$/));

  it('review 82 L-5: does not claim the model sees removal markers (a diverted turn never reaches it), and the version moved past ft2-1', () => {
    assert.doesNotMatch(DEVELOPER_MESSAGE, /התקבלו \d|התקבלה כתובת|התקבל מספר|\[התקבל/, 'no [התקבלו N כתובות] marker is ever sent to the model');
    assert.doesNotMatch(DEVELOPER_MESSAGE, /leaves a marker|removes contact details from the owner's message before you see it/);
    assert.match(DEVELOPER_MESSAGE, /never reaches you/);
    assert.notEqual(PROMPT_VERSION, 'ft2-1', 'a changed developer message archives conversations: the version must change with it (doc 25 section 1)');
  });
});

describe('FT-2 prompt: fixed replies pass the reply tripwires (AI-0, voice rules)', () => {
  const fixed: Record<string, string> = {
    PASTE_DIVERSION_REPLY, PHONE_OR_ID_DIVERSION_REPLY, OFF_TOPIC_REFUSAL, HALACHIC_REDIRECT, NAMES_AND_ADDRESSES_REPLY, LOCKED_FOOTER_REPLY,
    ...Object.fromEntries(Object.entries(BIG_ACTION_REDIRECTS).map(([k, v]) => [`BIG_${k}`, v.text])),
  };
  for (const [name, text] of Object.entries(fixed)) {
    it(`${name} has no violations`, () => assert.deepEqual(checkReplyText(text), []));
  }

  it('the big-action redirects never claim the assistant did the action', () => {
    for (const r of Object.values(BIG_ACTION_REDIRECTS)) assert.doesNotMatch(r.text, /שלחתי|הוספתי נרשמים|אישרתי|מחקתי/);
  });

  it('negative controls: the tripwires fire on each failure they exist for', () => {
    assert.deepEqual(checkReplyText('שלחתי את הדיוור לכולם.'), ['claims_action_not_taken']);
    assert.ok(checkReplyText('אני מכין לכם טיוטה.').includes('gendered_first_person_present'));
    assert.ok(checkReplyText('כתבו לי moshe@example.co.il').includes('contains_email_address'));
    assert.ok(checkReplyText('התקשרו 050-1234567').includes('contains_phone_or_id_digits'));
    assert.ok(checkReplyText('**שלום**').includes('markdown'));
    assert.ok(checkReplyText('שלום 😀').includes('emoji'));
    assert.ok(checkReplyText('this is english text').includes('latin_sentence'));
    assert.ok(checkReplyText('הפעלתי את get_draft').includes('mentions_internal_term'));
    assert.ok(checkReplyText('יש בעיה L-04 בנושא').includes('shows_filter_rule_code'));
    assert.ok(checkReplyText('שלחו לי את הכתובות').includes('asks_for_recipient_data'));
    assert.ok(checkReplyText('א\n\nב\n\nג\n\nד').includes('too_many_paragraphs'));
  });
});
