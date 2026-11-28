/**
 * R19-5 / O2 (red-team pass 9): a flag value that starts with `--` is an error (exit 64), so
 * `--operator --clear-drive-degradation shop` can never write a flag name into the audit row's
 * `detail.operator`. Unit for the parser; the subprocess cases pin the real script's exit code
 * (the argument check runs before any database is touched).
 */
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { flagValue, FlagValueError } from '../../../../scripts/lib/flags.ts';

const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), '../../../..');
const run = (args: string[]) => spawnSync('npx', ['tsx', 'scripts/tenant-settings.ts', ...args], {
  cwd: repoRoot, env: { ...process.env }, encoding: 'utf8', timeout: 60_000,
});

describe('R19-5: operator flag parsing', () => {
  it('returns the value after the flag, the fallback when absent or last', () => {
    assert.equal(flagValue(['--operator', 'dina (ticket #1)'], 'operator'), 'dina (ticket #1)');
    assert.equal(flagValue(['--slug', 'x'], 'operator'), undefined);
    assert.equal(flagValue(['--slug', 'x'], 'operator', 'fb'), 'fb');
    assert.equal(flagValue(['--operator'], 'operator'), undefined);
  });
  it('throws when the value starts with `--` (it is the next flag)', () => {
    assert.throws(() => flagValue(['--operator', '--clear-drive-degradation', 'shop'], 'operator'), FlagValueError);
    assert.throws(() => flagValue(['--reason', '--operator', 'x'], 'reason'), FlagValueError);
  });
  it('a single leading dash or an inner `--` is an ordinary value', () => {
    assert.equal(flagValue(['--operator', '-dina'], 'operator'), '-dina');
    assert.equal(flagValue(['--reason', 'ticket -- 4821'], 'reason'), 'ticket -- 4821');
  });
  it('the real script exits 64 for --operator and for --reason given a flag as their value', () => {
    const a = run(['--operator', '--clear-drive-degradation', 'shop', '--reason', 'x']);
    assert.equal(a.status, 64, `stderr:\n${a.stderr}`);
    assert.match(a.stderr, /--operator needs a value/);
    const b = run(['--operator', 'dina', '--clear-drive-degradation', 'shop', '--reason', '--database']);
    assert.equal(b.status, 64, `stderr:\n${b.stderr}`);
    assert.match(b.stderr, /--reason needs a value/);
  });
});
