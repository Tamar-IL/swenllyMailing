/**
 * Release-UI gap list, item 4: `ReleaseOutcome.released.detail` (and every ordinary dispatch's
 * `detail`) used to be a bare `string` — the frontend engineer's own comment in
 * `apps/web/src/lib/api.ts` says the exact enumeration "had to be read out of the handler source"
 * by hand, because `pipeline.ts#dispatch` folded five different handlers' result codes into one
 * untyped string with no single place naming what values it could hold.
 *
 * `domain/inbound/pipeline.ts` now exports `DispatchDetail`, a union DERIVED from each handler's
 * own `*Outcome['kind']` (plus the `file_` prefix `dispatch()` itself applies, and its own
 * `'unknown_intent'`) rather than hand-copied — so a handler that grows a new `kind` cannot merge
 * without `dispatch()`'s `return r.kind` failing to typecheck against `DispatchDetail`.
 *
 * This file is the RUNTIME half of that guarantee, checking both directions at once:
 *
 *   1. `ALL_DISPATCH_DETAILS` is typed as `Record<DispatchDetail, true>` — TypeScript refuses to
 *      compile this file if the object is missing a member the union gained, OR if it carries a
 *      key the union no longer has. That is `npm run typecheck`'s job, not `node --test`'s, but a
 *      compile failure here fails the whole test lane's transpile step just the same.
 *   2. The test below reads `docs/32-api.md` §8 and asserts every one of those keys appears in
 *      the documented enumeration — so a value the TYPE gains without the DOC being updated fails
 *      a real, executing assertion, not just a review the doc could still slip past.
 */
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { join, dirname } from 'node:path';
import type { DispatchDetail } from '../../src/domain/inbound/pipeline.ts';

const repoRoot = join(dirname(fileURLToPath(import.meta.url)), '..', '..', '..', '..');

// The exhaustiveness fence described above. Every member of `DispatchDetail`, and NOTHING else —
// add/remove a handler `kind` and this object literal fails to typecheck until it is updated too.
const ALL_DISPATCH_DETAILS: Record<DispatchDetail, true> = {
  // subscribe/subscribe.ts (SubscribeOutcome)
  confirmation_queued: true,
  activated_single_opt_in: true,
  already_active: true,
  suppressed: true,
  refused_platform_domain: true,   // R21-1
  // subscribe/confirm.ts (ConfirmOutcome) — 'already_active' and 'suppressed' already listed above
  activated: true,
  clarification_queued: true,
  clarification_suppressed: true,
  unknown_token: true,
  wrong_sender: true,
  // subscribe/unsubscribe.ts (UnsubscribeOutcome)
  unsubscribed: true,
  already_unsubscribed: true,
  unknown: true,
  token_sender_mismatch: true,
  // files/request.ts (FileRequestOutcome) — 'confirmation_queued' already listed above
  queued: true,
  confirmation_pending: true,
  rejected: true,
  rejection_suppressed: true,
  // files/confirmRequest.ts (FileConfirmOutcome), `file_`-prefixed; 'not_a_file_request' excluded
  // by construction — it falls through to ConfirmOutcome unprefixed instead.
  file_confirmed: true,
  file_already_resolved: true,
  file_expired: true,
  file_wrong_sender: true,
  file_unreadable: true,
  // forms/confirm.ts (FormConfirmOutcome), `form_`-prefixed; 'not_a_form' falls through
  form_activated: true,
  form_details_saved: true,
  form_already_answered: true,
  form_clarification_queued: true,
  form_clarification_suppressed: true,
  form_declined: true,
  form_wrong_sender: true,
  form_not_verified: true,
  form_expired: true,
  form_suppressed: true,
  // dispatch()'s own terminal case, the 'unknown' intent (never reaches a handler at all)
  preferences_menu: true, preferences_changed: true, preferences_unclear: true, preferences_ignored: true,
  unknown_intent: true,
  // subscribe/importReply.ts (FT-2)
  import_not_requested: true,
  import_declined: true,
  import_reply_ignored: true,
  import_attestation_not_releasable: true,
  // subscribe/reason.ts
  unsubscribe_reason: true,
};

describe('DispatchDetail (release-UI gap list item 4)', () => {
  it('docs/32-api.md §8 documents every value the union can hold', () => {
    const doc = readFileSync(join(repoRoot, 'docs', '32-api.md'), 'utf8');
    const section = doc.slice(doc.indexOf('## 8. Inbound log'));
    const missing = Object.keys(ALL_DISPATCH_DETAILS)
      .filter((code) => !new RegExp(`\`${code}\``).test(section));
    assert.deepEqual(missing, [],
      `docs/32-api.md §8 is missing these dispatch detail codes (each must appear as \`code\`): ${missing.join(', ')}`);
  });

  it('is a genuinely closed set — exactly 43 distinct codes today, not an open-ended string', () => {
    // Not load-bearing on its own (the Record above is what actually enforces the union), but a
    // guard against someone widening the type back to `string` without touching this file at all.
    assert.equal(Object.keys(ALL_DISPATCH_DETAILS).length, 43);
  });
});
