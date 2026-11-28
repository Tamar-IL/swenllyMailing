/**
 * scripts/lib/flags.ts -- operator CLI flag parsing (R19-5 / observation O2, red-team pass 9).
 *
 * `--operator --clear-drive-degradation shop --reason x` used to take the NEXT FLAG as the operator
 * identity ("--clear-drive-degradation") and write it into the audit row. A value that starts with
 * `--` is never a value: it is the next flag, so the call is a usage error, not an audit entry.
 */
export class FlagValueError extends Error {
  constructor(readonly flag: string, readonly got: string) {
    super(`--${flag} needs a value, but the next argument is the flag ${JSON.stringify(got)}`);
  }
}

/** The value after `--<name>`; `undefined` when the flag is absent or last. Throws on a `--`-prefixed value. */
export function flagValue(argv: readonly string[], name: string, fallback?: string): string | undefined {
  const index = argv.indexOf(`--${name}`);
  const value = index >= 0 ? argv[index + 1] : undefined;
  if (value === undefined || value === '') return fallback;
  if (value.startsWith('--')) throw new FlagValueError(name, value);
  return value;
}
