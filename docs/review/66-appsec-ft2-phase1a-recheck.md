# 66 — AppSec re-gate: FT-2 Phase 1a import backend

Re-check of `64` after fix commits 8db6d74, e187d07, ecf60cb, 5c5d7f0.

**Verdict: GO** for `IMPORT_COMMIT_ENABLED` in production from the AppSec side. Counsel sign-off on `import_invite` is still required separately. No new High or Medium findings.

Tests run: FT2.gate-fixes, FT2.import-api, import-core, import-config, import-privileges — 67/67 pass.
Not verified: a live S3 delete, load-testing the worker memory cap, and migrations 0310/0311 read line by line.

## Closed (entrance checked)
- **H-1 blob scope:** import bytes are stored under `scoped/<tenant>/<batch>/<sha>` in the fs, S3 and fake stores. fs and S3 enforce the key regex, and `discardBlob` deletes only its own key. A two-tenant regression test covers it.
- **H-2 parse DoS:**
  - The parse is streaming, aborts at maxRows+1, and runs in a worker thread with a 256 MB heap cap and a kill on `parseTimeoutMs`.
  - Each route's `bodyLimit` is maxBytesCsv+64 KiB, and an oversize upload gets a 413 from Content-Length.
  - Residual: decoding and paste conversion still run on the main thread, bounded by the 5 MB cap.
- **M-1 commit flag:** the flag fails closed. An unset flag is a boot refusal on a live deployment, and send time re-checks the flag.
- **M-2 keyring interlock:** `preflight()` runs at the top of `listen()`, so every role hits it. It reads `contact_attempts` per tenant under `withTenant`, so forced RLS cannot blind it. A test removes a key, and boot refuses.
- **M-3 preview oracle:**
  - Preview and a failed manual add are limited to 20 per hour per tenant on the injected clock, and both are audited. A forged digest counts against the same budget.
  - Residual (Low, accepted): the quota is a read-then-insert with no lock, so a parallel burst can overshoot 20 by a few.
- **L-1:** the finalise step is guarded by `status='parsing'`. A cancel during the parse rolls the rows back.
- **L-2:** `rows_fingerprint` is bound into the digest, and a test swaps rows while keeping the counts equal. Residual: group values are bound only through the mapping.
- **L-4:** delimiter sniffing ignores delimiters inside quotes.
- **L-5:** the count-failure audit stores `err.name` only.
- **Tombstone on actual send:** the tombstone is written in the send transaction, so addresses that were never sent stay re-importable.
  - Residual (Low, accepted): if that transaction fails, the address was mailed but has no tombstone. This is audited as `count_failed`, and the subscriber row still blocks a repeat.

## Open, non-blocking
- **L-3:** `lib/csvExport.ts` still has no production caller. The export route's own gate must re-check it with a hostile imported row.
- **L-6:** `record_import_objection` can still be executed by the app role. It is reached only through `importReply`, which sits behind the DMARC gate, so abuse would need a separate SQL injection. Tracked as a hardening ticket: add an audit row inside the function.

## New code
- **`IMPORT_INVITE_GRACE_MINUTES`:** validated as an integer ≥ 1. The send-time re-checks still run (flag, batch, pending, suppression, block list). No issue.
- **Migration 0318:** adds two nullable columns only, with no new grants or functions. The privilege snapshot and RLS tests pass.
- **INV-AI-2:** untouched. New audit, alert and error strings carry only counts, ids, key ids, error names and fixed codes.

## Before the flag flips (operational)
Set `CONTACT_HMAC_KEYS` to a non-dev key, and state `IMPORT_COMMIT_ENABLED` explicitly in the production env. Boot now enforces both.
