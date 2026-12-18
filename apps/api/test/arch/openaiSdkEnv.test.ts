/**
 * arch: the `openai` SDK's environment reads are a CHECKED-IN LIST (doc 20 section 0.2, 6.10).
 *
 * The SDK consults `OPENAI_*` variables (and, in its Azure/Bedrock/Vertex submodules, others) behind the caller's back: a base URL
 * would redirect the API key, `OPENAI_CUSTOM_HEADERS` adds headers no option can remove. The adapter passes every option explicitly
 * and config refuses the two it cannot override; this test makes a NEW variable in a future SDK version fail the build until a
 * person has read what it does and either overridden it in `adapters/openai/llm.ts` (and added it to the hostile set in
 * AS-03.openai-sdk-env.test.ts) or refused it in config. Bumping the pinned SDK is the moment this fires.
 *
 * It scans the installed package's JS for `readEnv('NAME')` (the SDK's one env helper, also written `(0, env_1.readEnv)('NAME')`)
 * and for direct `process.env.NAME` / `process.env['NAME']`, and fails on a `readEnv(` whose argument is not a literal.
 */
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync, readdirSync, statSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';

/** The names the pinned SDK (7.74.0) reads, reviewed. `core` ones are in the base client; the rest live in submodules the app never imports. */
const REVIEWED_SDK_ENV: readonly string[] = [
  // core client (client.js): each is overridden by an explicit option in adapters/openai/llm.ts or refused at boot
  'OPENAI_ADMIN_KEY',          // no option overrides it: config refuses the boot when set (SDK_REFUSED_ENV)
  'OPENAI_API_KEY', 'OPENAI_BASE_URL', 'OPENAI_ORG_ID', 'OPENAI_PROJECT_ID',   // explicit options; AS-03 sets them hostile
  'OPENAI_CUSTOM_HEADERS',     // no option overrides it: config refuses the boot when set (SDK_REFUSED_ENV)
  'OPENAI_LOG',                // explicit `logLevel: 'off'`
  'OPENAI_WEBHOOK_SECRET',     // webhooks are never used; the value would only be stored, never sent
  // read only by submodules the app never imports (azure, bedrock, vertex): listed so a rename or a new one still has to be seen
  'AWS_BEARER_TOKEN_BEDROCK', 'AWS_BEDROCK_BASE_URL', 'AWS_DEFAULT_REGION', 'AWS_REGION',
  'AZURE_OPENAI_API_KEY', 'AZURE_OPENAI_ENDPOINT', 'OPENAI_API_VERSION', 'GOOGLE_CLOUD_LOCATION', 'GOOGLE_CLOUD_PROJECT',
];

const pkgDir = (() => {                       // the package's `exports` hides package.json: walk up from the entry point
  let d = dirname(createRequire(import.meta.url).resolve('openai'));
  while (!existsSync(join(d, 'package.json')) || JSON.parse(readFileSync(join(d, 'package.json'), 'utf8')).name !== 'openai') d = dirname(d);
  return d;
})();
function jsFiles(dir: string): string[] {
  return readdirSync(dir).flatMap((n) => {
    if (n === 'node_modules') return [];
    const p = join(dir, n);
    return statSync(p).isDirectory() ? jsFiles(p) : /\.(m?js|cjs)$/.test(n) ? [p] : [];
  });
}

function scanSdkEnv(files: Record<string, string>): { names: string[]; dynamic: string[] } {
  const names = new Set<string>(); const dynamic: string[] = [];
  for (const [file, text] of Object.entries(files)) {
    for (const m of text.matchAll(/readEnv\)?\(\s*(['"])([A-Za-z0-9_]+)\1\s*\)/g)) names.add(m[2]!);
    for (const m of text.matchAll(/process\.env(?:\.([A-Za-z_][A-Za-z0-9_]*)|\[\s*['"]([A-Za-z0-9_]+)['"]\s*\])/g)) names.add((m[1] ?? m[2])!);
    for (const m of text.matchAll(/readEnv\)?\(\s*(?!['"][A-Za-z0-9_]+['"]\s*\))([^)]{0,40})/g)) {
      if (!/function readEnv|const readEnv|exports\.readEnv|readEnv =/.test(text.slice(Math.max(0, m.index! - 20), m.index! + 20))) dynamic.push(`${file}: readEnv(${m[1]}`);
    }
  }
  return { names: [...names].sort(), dynamic };
}

describe('arch: the openai SDK env-var tripwire', () => {
  const files = Object.fromEntries(jsFiles(pkgDir).map((f) => [f.slice(pkgDir.length + 1), readFileSync(f, 'utf8')]));

  it('the scan sees the installed SDK at all (otherwise an empty scan would pass for ever)', () => {
    assert.match(JSON.parse(readFileSync(join(pkgDir, 'package.json'), 'utf8')).version, /^\d+\.\d+\.\d+/);
    assert.ok(Object.keys(files).length > 50);
    assert.ok(scanSdkEnv(files).names.includes('OPENAI_BASE_URL'));
  });

  it('every environment variable the SDK reads is in the reviewed list, and every reviewed name is still read', () => {
    const { names, dynamic } = scanSdkEnv(files);
    assert.deepEqual(dynamic, [], 'a readEnv with a computed name cannot be reviewed: read the SDK and handle it');
    const fresh = names.filter((n) => !REVIEWED_SDK_ENV.includes(n));
    assert.deepEqual(fresh, [], `the openai SDK now reads ${fresh.join(', ')}: override it in adapters/openai/llm.ts or refuse it in config, then add it to REVIEWED_SDK_ENV and to AS-03.openai-sdk-env.test.ts`);
    const gone = REVIEWED_SDK_ENV.filter((n) => !names.includes(n));
    assert.deepEqual(gone, [], `${gone.join(', ')} no longer read: prune the reviewed list`);
  });

  it('NEGATIVE CONTROL: the scanner flags a new name, a direct process.env read, and a computed name', () => {
    const s = scanSdkEnv({ 'a.js': "const x = (0, env_1.readEnv)('OPENAI_NEW_THING'); const y = process.env['OPENAI_OTHER']; const z = process.env.OPENAI_THIRD;", 'b.js': 'readEnv(name)' });
    assert.deepEqual(s.names, ['OPENAI_NEW_THING', 'OPENAI_OTHER', 'OPENAI_THIRD']);
    assert.equal(s.dynamic.length, 1);
  });
});
