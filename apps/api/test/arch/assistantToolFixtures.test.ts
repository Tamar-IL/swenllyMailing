/**
 * FT-2 Phase 4 arch test (doc 20 section 7, Minor 1): every tool in `tools/registry.ts` has a row in the canary fixture table
 * (`helpers/assistantFixtures.ts`), so the registry-driven sweep (`integration/assistant-canary-sweep.test.ts`) exercises it.
 * A tool added to the registry without a row fails the build here, BEFORE the sweep could silently skip it. The checker is a
 * pure function and is shown to fail on a missing row, a stale row and a table with no success case.
 */
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { INPUT_CLASSES, TOOL_FIXTURES } from '../helpers/assistantFixtures.ts';
import type { FixtureRow } from '../helpers/assistantFixtures.ts';
import { TOOL_REGISTRY } from '../../src/domain/assistant/tools/registry.ts';
import { TOOL_NAMES } from '../../src/domain/assistant/prompt/index.ts';

export function fixtureViolations(registered: readonly string[], table: Readonly<Record<string, readonly FixtureRow[]>>): string[] {
  const out: string[] = [];
  for (const name of registered) {
    const rows = table[name];
    if (!rows || rows.length === 0) { out.push(`${name}: registered tool with no fixture row`); continue; }
    if (!rows.some((r) => r.cls === 'typical')) out.push(`${name}: no 'typical' row (the success path would never be canaried)`);
    for (const r of rows) if (!(INPUT_CLASSES as readonly string[]).includes(r.cls)) out.push(`${name}: unknown input class '${r.cls}'`);
  }
  for (const name of Object.keys(table)) if (!registered.includes(name)) out.push(`${name}: fixture rows for a tool that is not registered`);
  return out;
}

describe('arch: every registered assistant tool has canary fixture rows', () => {
  it('the registry, the frozen prompt tool list and the fixture table name the same tools', () => {
    assert.deepEqual(Object.keys(TOOL_REGISTRY).sort(), [...TOOL_NAMES].sort());
    assert.deepEqual(fixtureViolations(Object.keys(TOOL_REGISTRY), TOOL_FIXTURES), []);
  });
  it('the checker fails on a missing row, an empty row list, a stale row, a missing success case and an unknown class', () => {
    const reg = ['a', 'b'];
    const row = (cls: string) => ({ cls, args: () => ({}) }) as unknown as FixtureRow;
    assert.deepEqual(fixtureViolations(reg, { a: [row('typical')], b: [row('typical')] }), []);
    assert.equal(fixtureViolations(reg, { a: [row('typical')] }).length, 1, 'b has no row');
    assert.equal(fixtureViolations(reg, { a: [row('typical')], b: [] }).length, 1, 'b has an empty list');
    assert.equal(fixtureViolations(reg, { a: [row('typical')], b: [row('typical')], c: [row('typical')] }).length, 1, 'c is not registered');
    assert.equal(fixtureViolations(reg, { a: [row('typical')], b: [row('not_found')] }).length, 1, 'b has no typical row');
    assert.equal(fixtureViolations(reg, { a: [row('typical')], b: [row('typical'), row('weird')] }).length, 1, 'unknown class');
  });
});
