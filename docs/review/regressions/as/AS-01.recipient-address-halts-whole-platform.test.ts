/**
 * AS-01 (Medium) — a TENANT-CHOSEN recipient address can halt every tenant's sending.
 *
 * `mapSesError` decides "the SENDER identity is unverified" by `failed.includes(fromDomain)` over
 * SES's "identities failed the check: <list>" text. In the sandbox (and any account where the
 * recipient must be verified) that list names the RECIPIENT. A subscriber address that merely
 * CONTAINS the platform mail domain therefore turns an ordinary per-recipient refusal into
 * `ProviderSuspendedError`, which `sendBroadcast` treats as an account-wide halt (all tenants,
 * until an operator runs `--clear-provider-halt`).
 *
 * Copy to apps/api/test/unit/ to run. EXPECTED to FAIL today.
 */
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { mapSesError } from '../../src/adapters/ses/outbound.ts';
import { PermanentError, ProviderSuspendedError } from '../../src/lib/errors.ts';

const FROM = 'broadcast@mg.swenlly.com';
const rejected = (list: string) => Object.assign(new Error(
  `Email address is not verified. The following identities failed the check in region EU-CENTRAL-1: ${list}`),
  { name: 'MessageRejected', $metadata: { httpStatusCode: 400 } });

describe('AS-01: only the SENDER being on the failed list is a platform halt', () => {
  it('control: the sender on the list IS a halt (the check must still work)', () => {
    assert.ok(mapSesError(rejected(FROM), { fromAddress: FROM }) instanceof ProviderSuspendedError);
  });

  for (const recipient of ['anyone@mg.swenlly.com', 'mg.swenlly.com@example.org', `${FROM}.victim@example.org`]) {
    it(`recipient ${recipient} on the failed list is that recipient's refusal, not a halt`, () => {
      const err = mapSesError(rejected(recipient), { fromAddress: FROM });
      assert.ok(err instanceof PermanentError,
        `got ${err.constructor.name}: a subscriber address halted the platform`);
    });
  }
});
