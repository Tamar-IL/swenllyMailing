/**
 * apps/api/test/arch/imports.test.ts — the dependency rule of architecture §2, enforced.
 *
 *   http/  ──▶  domain/  ◀──  adapters/          composition/ wires adapters into domain
 *
 * "Arrows point inward only." `domain/**` may import `ports/`, `db/`, `lib/` — and nothing from
 * `adapters/**` or `http/**`. `composition.ts` is the ONLY file allowed to import both layers.
 *
 * This is a build gate rather than a review convention because the failure it prevents is
 * gradual: one `import { MAILGUN_FIELD } from '../adapters/...'` in a domain module, and the
 * port abstraction that makes the whole system testable without credentials is gone — with every
 * test still green.
 *
 * It also enforces §7.2's "there is no `process.env` access below `config.ts`".
 */
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join, relative, resolve } from 'node:path';

const SRC = resolve(import.meta.dirname, '../../src');

function sourceFiles(dir: string): string[] {
  const out: string[] = [];
  for (const entry of readdirSync(dir)) {
    const full = join(dir, entry);
    if (statSync(full).isDirectory()) out.push(...sourceFiles(full));
    else if (entry.endsWith('.ts')) out.push(full);
  }
  return out;
}

const IMPORT = /(?:^|\n)\s*(?:import|export)[\s\S]{0,400}?from\s+['"]([^'"]+)['"]/g;

function importsOf(file: string): string[] {
  const text = readFileSync(file, 'utf8');
  const specs: string[] = [];
  for (const m of text.matchAll(IMPORT)) if (m[1]) specs.push(m[1]);
  return specs;
}

/** Resolve a relative specifier to a repo-relative src path, e.g. `domain/inbound/pipeline.ts`. */
function targetOf(file: string, spec: string): string | null {
  if (!spec.startsWith('.')) return null;
  return relative(SRC, resolve(join(file, '..'), spec)).replaceAll('\\', '/');
}

const files = sourceFiles(SRC);
const inLayer = (file: string, layer: string): boolean =>
  relative(SRC, file).replaceAll('\\', '/').startsWith(`${layer}/`);

describe('arch: the import boundary (§2)', () => {
  it('finds the source tree it is supposed to police', () => {
    assert.ok(files.length > 25, `expected the api sources, found ${files.length} files`);
  });

  it('domain/** never imports adapters/**', () => {
    const violations: string[] = [];
    for (const file of files.filter((f) => inLayer(f, 'domain'))) {
      for (const spec of importsOf(file)) {
        const target = targetOf(file, spec);
        if (target?.startsWith('adapters/')) violations.push(`${relative(SRC, file)} -> ${target}`);
      }
    }
    assert.deepEqual(violations, [], 'a domain module reached into an adapter; the port layer is the seam');
  });

  it('domain/** never imports http/**', () => {
    const violations: string[] = [];
    for (const file of files.filter((f) => inLayer(f, 'domain'))) {
      for (const spec of importsOf(file)) {
        const target = targetOf(file, spec);
        if (target?.startsWith('http/')) violations.push(`${relative(SRC, file)} -> ${target}`);
      }
    }
    assert.deepEqual(violations, []);
  });

  it('adapters/** never imports domain/** — an adapter knows nothing about the business', () => {
    const violations: string[] = [];
    for (const file of files.filter((f) => inLayer(f, 'adapters'))) {
      for (const spec of importsOf(file)) {
        const target = targetOf(file, spec);
        if (target?.startsWith('domain/')) violations.push(`${relative(SRC, file)} -> ${target}`);
      }
    }
    assert.deepEqual(violations, []);
  });

  // Stronger than §2 asks for, and true as built: `composition.ts` imports the adapters and the
  // PORT TYPES only, and `app.ts` receives the assembled `Ports` object. So no file at all holds
  // both halves. Asserting the stronger property is what keeps it from quietly weakening.
  it('no file imports both adapters/** and domain|http/**', () => {
    const both: string[] = [];
    for (const file of files) {
      const targets = importsOf(file).map((s) => targetOf(file, s)).filter((t): t is string => t !== null);
      const touchesAdapters = targets.some((t) => t.startsWith('adapters/'));
      const touchesInner = targets.some((t) => t.startsWith('domain/') || t.startsWith('http/'));
      if (touchesAdapters && touchesInner) both.push(relative(SRC, file));
    }
    assert.deepEqual(both, [],
      'the adapter layer reaches the domain only through the Ports object composition.ts builds');
  });

  it('ports/** depends on nothing but itself — it is the vocabulary, not a participant', () => {
    const violations: string[] = [];
    for (const file of files.filter((f) => inLayer(f, 'ports'))) {
      for (const spec of importsOf(file)) {
        const target = targetOf(file, spec);
        if (target && !target.startsWith('ports/')) violations.push(`${relative(SRC, file)} -> ${target}`);
      }
    }
    assert.deepEqual(violations, []);
  });
});

describe('arch: config is the only reader of the environment (§7.2)', () => {
  it('no file below config.ts touches process.env', () => {
    const allowed = new Set(['config.ts', 'main.ts']);
    const violations: string[] = [];
    for (const file of files) {
      const rel = relative(SRC, file).replaceAll('\\', '/');
      if (allowed.has(rel)) continue;
      const text = readFileSync(file, 'utf8');
      if (/process\.env/.test(text)) violations.push(rel);
    }
    assert.deepEqual(violations, [],
      'config is read once into an immutable object and injected; nothing below it reads env');
  });
});
