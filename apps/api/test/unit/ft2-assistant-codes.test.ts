/**
 * RT91-08 (review 91): the prompt and the tool schemas are written separately, so nothing compared them. This test derives both sets
 * from the code: the error codes the tools can return (`MODEL_ERROR_CODES`, from the registry) against the codes the developer message
 * and the tool descriptions name, in both directions; and the result fields `get_import_status` describes against its result schema.
 */
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { z } from 'zod';
import { ASSISTANT_TOOLS, DEVELOPER_MESSAGE } from '../../src/domain/assistant/prompt/index.ts';
import { MODEL_ERROR_CODES, TOOL_ERR_CODES, TOOL_REGISTRY } from '../../src/domain/assistant/tools/registry.ts';

/** The codes the developer message's error bullet names: the comma lists before each "(" in the clause list. */
export function promptCodes(msg: string): string[] {
  const m = /The codes and what to do: ([^\n]*?) Never retry/.exec(msg);
  assert.ok(m, 'the error bullet exists');
  return m[1]!.split(';').flatMap((clause) => clause.split('(')[0]!.split(',').map((c) => c.trim()).filter(Boolean));
}
/** Codes a tool description says a call "fails with". */
export function descriptionCodes(desc: string): string[] {
  const out: string[] = [];
  for (const m of desc.matchAll(/fails? (?:with|\()\s*([a-z_]+(?:\s*\/\s*[a-z_]+)*)/g)) out.push(...m[1]!.split('/').map((c) => c.trim()));
  return out;
}
const sorted = (a: Iterable<string>) => [...new Set(a)].sort();

describe('RT91-08: the prompt names exactly the error codes the tools return', () => {
  it('the developer message names every code the tools can return, and no other', () => {
    assert.deepEqual(sorted(promptCodes(DEVELOPER_MESSAGE)), sorted(MODEL_ERROR_CODES));
  });
  it('every tool schema allows only registry codes, and the registry set is the ERR list plus the runner codes', () => {
    for (const [name, def] of Object.entries(TOOL_REGISTRY)) {
      const u = def.result as z.ZodUnion<[z.ZodTypeAny, ...z.ZodTypeAny[]]>;
      const fail = (u.options ?? []).find((o: z.ZodTypeAny) => o instanceof z.ZodObject && 'error' in o.shape);
      if (fail) assert.deepEqual(sorted((fail as z.ZodObject<any>).shape.error.options), sorted(TOOL_ERR_CODES), name);
    }
  });
  it('every code a tool description says a call fails with is a real code', () => {
    const named = ASSISTANT_TOOLS.flatMap((t) => descriptionCodes(t.description));
    assert.ok(named.length >= 4, 'the extractor finds the codes (draft_changed, draft_not_editable, conflict_duplicate, reserved_group_name, rate_limited)');
    for (const c of named) assert.ok(MODEL_ERROR_CODES.includes(c), `${c} is returned by no tool`);
  });
  it('the codes the old prompt explained but no tool returns stay gone', () => {
    const all = DEVELOPER_MESSAGE + ASSISTANT_TOOLS.map((t) => t.description).join('\n');
    for (const c of ['draft_locked', 'placeholder_mismatch', 'placeholder_unknown', 'not_permitted']) assert.ok(!all.includes(c), c);
  });
  it('negative control: a phantom code, or a missing real one, makes the comparison fail', () => {
    const phantom = DEVELOPER_MESSAGE.replace('draft_not_editable (', 'draft_locked, draft_not_editable (');
    assert.notDeepEqual(sorted(promptCodes(phantom)), sorted(MODEL_ERROR_CODES));
    const missing = DEVELOPER_MESSAGE.replace('too_many_groups (', 'too_many_groupz (');
    assert.notDeepEqual(sorted(promptCodes(missing)), sorted(MODEL_ERROR_CODES));
    assert.deepEqual(descriptionCodes('it fails with draft_locked / rate_limited: stop'), ['draft_locked', 'rate_limited']);
  });
});

describe('RT91-08: get_import_status describes exactly the fields its result schema carries', () => {
  const desc = ASSISTANT_TOOLS.find((t) => t.name === 'get_import_status')!.description;
  const u = TOOL_REGISTRY.get_import_status.result as z.ZodUnion<[z.ZodTypeAny, ...z.ZodTypeAny[]]>;
  const okShape = (u.options.find((o: z.ZodTypeAny) => o instanceof z.ZodObject && 'processing_status' in o.shape) as z.ZodObject<any>).shape;
  const fields = Object.keys(okShape).filter((k) => k !== 'ok');
  it('every schema field is named in the description, and the description names no field the schema lacks', () => {
    for (const f of fields) assert.ok(desc.includes(f), `${f} missing from the description`);
    const listed = /Status of one import the owner started: ([^.]*?)\. Counts and codes only/.exec(desc);
    assert.ok(listed);
    const named = listed[1]!.replace(/ and an error_code if processing failed/, ', error_code').split(',').map((x) => x.trim()).filter(Boolean);
    assert.deepEqual(sorted(named), sorted(fields));
  });
  it('commit_status is a closed enum in the allow-list schema', () => {
    assert.equal(okShape.commit_status instanceof z.ZodEnum, true);
    assert.deepEqual([...okShape.commit_status.options].sort(), ['available', 'held_for_review', 'unavailable']);
    const sample = { ok: true, processing_status: 'staged', recipients_extracted: 1, invalid_count: 0, duplicate_count: 0, already_on_list_count: 0, not_invitable_count: 0, role_count: 0, error_code: null };
    for (const v of ['available', 'held_for_review', 'unavailable']) assert.equal(TOOL_REGISTRY.get_import_status.result.safeParse({ ...sample, commit_status: v }).success, true);
    assert.equal(TOOL_REGISTRY.get_import_status.result.safeParse(sample).success, false, 'a result without the status never reaches the model');
    assert.equal(TOOL_REGISTRY.get_import_status.result.safeParse({ ...sample, commit_status: 'yes' }).success, false);
    assert.equal(TOOL_REGISTRY.get_import_status.result.safeParse({ ...sample, commit_status: 'available', commit_available: true }).success, false, 'the old boolean is not accepted (strict)');
    assert.equal(TOOL_REGISTRY.get_import_status.result.safeParse({ ...sample, commit_status: 'available', reason: 'trial_review_pending' }).success, false, 'no reason leaks (strict)');
  });

});
