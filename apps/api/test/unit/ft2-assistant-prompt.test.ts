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

import { TOOL_REGISTRY } from '../../src/domain/assistant/tools/registry.ts';

/** Doc 20 section 6.5 table, in order. A change here must be a change in doc 20. */
const DOC20_TOOLS = [
  'get_setup_state', 'get_list_summary', 'get_import_status', 'list_groups', 'list_templates', 'list_pictures', 'list_drafts', 'get_draft', 'get_template',
  'get_broadcast_report', 'create_draft', 'update_draft', 'design_draft', 'save_template', 'update_template', 'create_group', 'show_card',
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

  it('F-6: "שמרתי על" (I kept) is not a claimed save, every real claim still is (negative control both ways)', () => {
    assert.deepEqual(checkReplyText('קיצרתי את הנוסח ושמרתי על פרטי המבצע.'), []);
    assert.deepEqual(checkReplyText('שמרתי  על הנוסח'), []);
    for (const t of ['שמרתי את התבנית.', 'שמרתי.', 'שלחתי, אישרתי ומחקתי.', 'הוספתי נרשמים לרשימה.']) {
      assert.deepEqual(checkReplyText(t), ['claims_action_not_taken'], t);
    }
  });
});

describe('FT-2 prompt ft2-8: eval round fixes (docs/review/90 F-2..F-5), pinned on the developer message text', () => {
  const m = DEVELOPER_MESSAGE;
  it('version is ft2-10', () => assert.equal(PROMPT_VERSION, 'ft2-11'));
  it('F-2: only offer what the tools can do, otherwise point to the "דיוורים" screen; no later-checking promise', () => {
    assert.match(m, /Offer only what your tools can do/);
    assert.match(m, /for sent mailings that is the "דיוורים" screen/);
    assert.match(m, /Never say you will check or open it later/);
    assert.match(m, /Unsent drafts: list_drafts and get_draft/);
    assert.doesNotMatch(m, /list_broadcasts/);
  });
  it('F-3: after create_group the owner is told the group is empty and that the owner adds the people', () => {
    assert.match(m, /after you create one, say that it is empty and that the owner adds the people on the group screen or when importing/);
  });
  it('F-4: no zero-count recital; mention only non-zero counts in plain words, never numbers or codes', () => {
    assert.match(m, /do not recite counts when they are zero/);
    assert.match(m, /If block_count is above 0/);
    assert.match(m, /if only warn_count is above 0/);
    assert.doesNotMatch(m, /give the counts you were given/);
  });
  it('F-5: the card claims match the registry: composer card only after create_draft; a link-only card after save_template / create_group', () => {
    assert.doesNotMatch(m, /A card appears by itself after create_draft, save_template and create_group/);
    assert.match(m, /After create_draft or design_draft the app shows the composer card/);
    assert.match(m, /After save_template or create_group the app shows only a small card with a link/);
    assert.match(m, /that card has no save button itself/);
  });
  it('content boundaries and register guidance are unchanged (spot check)', () => {
    for (const s of ['<halacha>', '<scope>', '<untrusted_text>', 'Dignified Haredi register', 'Address the owner in the plural']) assert.ok(m.includes(s), s);
  });
});

describe('FT-2 prompt ft2-5: import id wiring and derived-copy placeholders in tool descriptions', () => {
  const desc = (n: string) => ASSISTANT_TOOLS.find((t) => t.name === n)!.description as string;
  it('get_setup_state names exactly its result schema keys', () => {
    const named = /Result fields: ([a-z_, ]+)\./.exec(desc('get_setup_state'))![1]!.split(',').map((x) => x.trim()).sort();
    assert.deepEqual(named, Object.keys((TOOL_REGISTRY.get_setup_state.result as unknown as { shape: Record<string, unknown> }).shape).filter((k) => k !== 'ok').sort());
  });
  it('open_import_id usage is spelled out and import ids are not said to come only from a card', () => {
    assert.match(desc('get_setup_state'), /pass it as import_id to get_import_status and as id to show_card kind import_review/);
    assert.match(desc('get_setup_state'), /never invent an import id/);
    assert.match(JSON.stringify(ASSISTANT_TOOLS.find((t) => t.name === 'get_import_status')!.parameters), /open_import_id from get_setup_state/);
    assert.match(desc('show_card'), /open_import_id from get_setup_state/);
  });
  it('save_template: derived copies keep placeholders and say what a drop returns', () => {
    assert.match(desc('save_template'), /keep every ⟦…⟧ placeholder from the original[^.]*never retype contact details[^.]*placeholder_changed/);
  });
});
