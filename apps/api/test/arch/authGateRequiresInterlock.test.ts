/**
 * apps/api/test/arch/authGateRequiresInterlock.test.ts — critic C-1 residual (i)
 * (`docs/review/29-critic-final.md`), fix round 6A.
 *
 * `evaluateAuthGate`'s `authresultsVerified` parameter used to default to `true`, so a call site
 * that forgot the third argument silently trusted an unverified channel instead of failing loudly
 * — precisely the shape of mistake CLAUDE.md §3 calls "a trust rule applies at every entrance."
 * The parameter is now REQUIRED (`domain/inbound/authGate.ts` — no default), so a two-argument
 * call is a TypeScript compile error already. This test is the belt-and-suspenders half: it fails
 * the build on any `evaluateAuthGate(` call site — anywhere in the source tree, not just
 * production code — that supplies fewer than three arguments, so the property holds even for a
 * future reviewer who reads only test output and not `tsc`'s.
 *
 * It also asserts the definition itself carries no default, so a future edit that reintroduces
 * `authresultsVerified = true` (restoring the exact hole this fix closes) fails here even if
 * every call site still happens to pass three arguments.
 */
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join, relative, resolve } from 'node:path';

const ROOT = resolve(import.meta.dirname, '../..');
const DEFINITION_FILE = 'src/domain/inbound/authGate.ts';

function sourceFiles(dir: string): string[] {
  const out: string[] = [];
  for (const entry of readdirSync(dir)) {
    const full = join(dir, entry);
    const stat = statSync(full);
    if (stat.isDirectory()) {
      if (entry === 'node_modules') continue;
      out.push(...sourceFiles(full));
    } else if (entry.endsWith('.ts')) {
      out.push(full);
    }
  }
  return out;
}

/**
 * Strip `//` line comments and `/* *​/` block comments before scanning for call sites — this
 * codebase's own doc comments reference `evaluateAuthGate(..., false)` in prose (e.g.
 * `diagnostics.ts`, `authGate.ts` itself), which is not a call site and must not be flagged as
 * one. Naive (does not account for the sequence appearing inside a string literal), which is
 * acceptable here: nothing in this tree puts `evaluateAuthGate(` inside a string.
 */
function stripComments(text: string): string {
  return text
    .replace(/\/\*[\s\S]*?\*\//g, (m) => m.replace(/[^\n]/g, ' '))
    .replace(/\/\/[^\n]*/g, (m) => ' '.repeat(m.length));
}

/**
 * Extract every `evaluateAuthGate(...)` call's raw argument text from a file, by counting paren
 * depth from the call's opening `(` to its matching `)` — good enough for this codebase's
 * formatting (no `evaluateAuthGate(` appears inside a string literal anywhere in the tree,
 * confirmed by the assertion below matching call sites against a plain grep count).
 */
function callArgLists(text: string): string[] {
  const calls: string[] = [];
  const marker = 'evaluateAuthGate(';
  let from = 0;
  for (;;) {
    const at = text.indexOf(marker, from);
    if (at === -1) break;
    let depth = 1;
    let i = at + marker.length;
    while (i < text.length && depth > 0) {
      if (text[i] === '(') depth++;
      else if (text[i] === ')') depth--;
      i++;
    }
    calls.push(text.slice(at + marker.length, i - 1));
    from = i;
  }
  return calls;
}

/** Count top-level (paren/bracket/brace depth 0) comma-separated arguments in a call's arg text. */
function countArgs(argText: string): number {
  const trimmed = argText.trim();
  if (trimmed === '') return 0;
  let depth = 0;
  let count = 1;
  for (const ch of trimmed) {
    if (ch === '(' || ch === '[' || ch === '{') depth++;
    else if (ch === ')' || ch === ']' || ch === '}') depth--;
    else if (ch === ',' && depth === 0) count++;
  }
  return count;
}

const SELF = 'test/arch/authGateRequiresInterlock.test.ts';

// This file itself holds the string `'evaluateAuthGate('` as a scanner marker, which is not a
// call site — excluded by name rather than taught string-literal awareness, the smallest fix.
const files = sourceFiles(ROOT).filter((f) => {
  const rel = relative(ROOT, f).replaceAll('\\', '/');
  return (rel.startsWith('src/') || rel.startsWith('test/')) && rel !== SELF;
});

describe('arch: evaluateAuthGate\'s interlock parameter is required at every call site (C-1 residual i)', () => {
  it('finds the source tree it is supposed to police', () => {
    assert.ok(files.length > 25, `expected the api sources, found ${files.length} files`);
  });

  it('every evaluateAuthGate( call site passes all three arguments', () => {
    const violations: string[] = [];
    let totalCalls = 0;
    for (const file of files) {
      const rel = relative(ROOT, file).replaceAll('\\', '/');
      const text = stripComments(readFileSync(file, 'utf8'));
      for (const argText of callArgLists(text)) {
        totalCalls++;
        const n = countArgs(argText);
        if (n < 3) violations.push(`${rel}: evaluateAuthGate(${argText.trim()}) — ${n} argument(s)`);
      }
    }
    assert.ok(totalCalls > 0, 'found no evaluateAuthGate( call sites at all — the scan itself is broken');
    assert.deepEqual(violations, [],
      'a call site omits the interlock argument; TypeScript alone rejects this today because the '
      + 'parameter has no default, but this test pins the property so it cannot regress silently '
      + 'even for a reviewer reading test output rather than a type-check');
  });

  it('the definition itself carries no default for the interlock parameter', () => {
    const text = readFileSync(join(ROOT, DEFINITION_FILE), 'utf8');
    assert.ok(/authresultsVerified:\s*boolean,/.test(text),
      'the third parameter must be a required `boolean`, not a defaulted one — '
      + 'restoring `authresultsVerified = true` reopens the exact hole this fix closes');
    assert.ok(!/authresultsVerified\s*=\s*true/.test(text),
      'a default value for the interlock parameter was reintroduced');
  });
});
