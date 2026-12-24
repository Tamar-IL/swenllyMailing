/**
 * The two-language rules that a type check cannot see (design 27 §11):
 *  - no Hebrew is written in a component, a page or a library: it would stay Hebrew on an English screen;
 *  - words are taken from `i18n/index.ts` only: a `he*` file imported directly never changes with the language.
 * The scan reads the syntax tree, so a comment may quote Hebrew and a `//` inside a string hides nothing.
 */
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join, relative, resolve } from 'node:path';
import ts from 'typescript';

const SRC = resolve(import.meta.dirname, '../src');
const under = (dir: string): string[] => readdirSync(dir).flatMap((e) => {
  const full = join(dir, e);
  return statSync(full).isDirectory() ? under(full) : /\.tsx?$/.test(e) ? [full] : [];
});
const OUTSIDE = under(SRC).filter((f) => !relative(SRC, f).startsWith('i18n/'));
const parse = (file: string, source: string) => ts.createSourceFile(file, source, ts.ScriptTarget.Latest, true, file.endsWith('x') ? ts.ScriptKind.TSX : ts.ScriptKind.TS);
const walk = (node: ts.Node, visit: (n: ts.Node) => void): void => { visit(node); ts.forEachChild(node, (c) => walk(c, visit)); };

export function hebrewIn(file: string, source: string): string[] {
  const found: string[] = [];
  walk(parse(file, source), (n) => {
    const text = ts.isStringLiteralLike(n) || ts.isJsxText(n) || ts.isTemplateHead(n) || ts.isTemplateMiddle(n) || ts.isTemplateTail(n) || ts.isRegularExpressionLiteral(n) ? n.text : '';
    if (/[\u0590-\u05FF]/.test(text)) found.push(text.trim().slice(0, 60));
  });
  return found;
}

/** `lib/format.ts` needs its few words before any dictionary is loaded. `message.he.ts` is what readers get, not screen words. */
const DIRECT = /i18n\/(he|en)(?!Format)(?!brew)\w*\.ts$/;
export function directImports(file: string, source: string): string[] {
  const found: string[] = [];
  walk(parse(file, source), (n) => {
    if (!ts.isImportDeclaration(n) || n.importClause?.isTypeOnly) return;
    const from = (n.moduleSpecifier as ts.StringLiteral).text;
    if (DIRECT.test(from)) found.push(from);
  });
  return found;
}

describe('two languages: the source', () => {
  it('has no Hebrew outside i18n/', () => {
    assert.deepEqual(OUTSIDE.flatMap((f) => hebrewIn(f, readFileSync(f, 'utf8')).map((t) => `${relative(SRC, f)}: ${t}`)), []);
  });
  it('takes words from i18n/index.ts, never from a he*/en* file', () => {
    assert.deepEqual(OUTSIDE.flatMap((f) => directImports(f, readFileSync(f, 'utf8')).map((t) => `${relative(SRC, f)}: ${t}`)), []);
  });
  it('and both checks see what they are for', () => {
    assert.equal(hebrewIn('a.tsx', 'export const A = () => <p title="x">{`a ${1} שלום`}</p>; // הערה').length, 1);
    assert.equal(hebrewIn('a.tsx', 'export const A = () => <p>שלום</p>;').length, 1);
    assert.equal(hebrewIn('a.ts', "const url = 'http://x'; const w = 'שלום';").length, 1);
    assert.equal(hebrewIn('a.ts', '// שלום\n/* שלום */\nexport {};').length, 0);
    assert.equal(directImports('a.ts', "import * as he from '../i18n/he.ts';\nimport { x } from '../i18n/hePeople.ts';\nimport type { T } from '../i18n/heFlows.ts';\nimport * as m from '../i18n/message.he.ts';\nimport { main } from '../i18n/index.ts';").length, 2);
  });
});
