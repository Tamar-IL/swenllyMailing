# 64 - AppSec gate: FT-2 Phase 1a (import backend), commits 08a6a8e..91ed097

Reviewer: AppSec. Method: read the diff, the routes, service, jobs, migrations 0305/0310-0317, rls.sql, and
ran ad-hoc csv-parse probes. `FT2.import-api` and `B1.import-replies.pipeline` acceptance tests: 31/31 pass.
Not verified: live Postgres privilege probes of the SECURITY DEFINER functions beyond reading the DDL; 0310/0311 DDL line by line.

## Verdict: NO-GO to enable IMPORT_COMMIT_ENABLED in production until H-1, H-2 and M-1 are fixed. The flag-off shipping state is acceptable.

Authz/IDOR, CSRF, the commit flag, the digest binding, the DMARC gate, the release asymmetry and the interlock all held under review (see "Held").

## High

### H-1 Cross-tenant blob deletion via content-addressed store (integrity/availability)
- Evidence: `domain/import/service.ts:165-176` (`discardBlob`) decides "is this blob still referenced?" inside `db.withTenant(tenantId)`. `files` and `import_batches` are RLS-scoped, so it only sees the CALLER's references. The blob store is global and content-addressed (`adapters/blob-fs/blobStore.ts:26-45`, key = `sha256/<digest>`; same for S3).
- Exploit: tenant A downloads any text-like file tenant B shares publicly (or a CSV B imported), uploads the identical bytes to `POST /api/imports`. The scanner passes plain text, the parse job finishes or fails, `discardBlob` sees no A-side reference and `blobStore.delete`s `sha256/<digest>`. B's `files.blob_key` now dangles: permanent data loss, no audit on B's side.
- Fix: never delete from the shared store in the import path. Either store import bytes under a tenant/batch-scoped key (`import/<tenant>/<batch>`), or reference-count on the system pool across ALL tenants (files, import_batches, broadcast attachments) and delete via the retention sweep only. Add a two-tenant regression test.

### H-2 Parse DoS: IMPORT_PARSE_TIMEOUT_MS is dead config; row limit is checked after full allocation
- Evidence: `parseTimeoutMs` is read only in `config.ts:538,1292`; nothing enforces it. `parseCsv.ts:30-36` calls `csv-parse/sync` over the whole text and checks `records.length > maxRows` afterwards, contradicting the header claim ("limits enforced DURING the parse"). `max_record_size` bounds one record, not the record count.
- Exploit (measured): a 5 MB file `email\n` + `a\n` x 2.49M parses to 2,490,001 records in ~0.9 s of blocked event loop and ~570 MB RSS before `too_many_rows` fires. Each Free/trial tenant may hold 3 staged batches (`IMPORT_MAX_STAGED_PER_TENANT`); a few tenants or a few concurrent parse jobs OOM the worker, and if the worker shares the API process the whole API stalls. The 30 MB `bodyLimit` also buffers the full raw multipart before the 5 MB check (`createFromBytes` 413 is post-buffer).
- Fix: use the streaming `csv-parse` API with `to_line = maxRows + 1` (or count in `on_record`/`info.records` and abort), `max_record_size`, and run the parse in a `worker_thread`/child process with `resourceLimits` and a real `parseTimeoutMs` kill. Reject `Content-Length` > maxBytesCsv + overhead on this route. Add a test that a 2.5M-row file fails fast (the gate that has never been seen to fail).

## Medium

### M-1 Commit flag fails OPEN off the `production` literal
- Evidence: `config.ts:1288` `commitEnabled: e.IMPORT_COMMIT_ENABLED ?? e.NODE_ENV !== 'production'`. A live deploy with `NODE_ENV=staging|development` and the variable unset ships real invites. The repo uses `isLiveDeployment` for exactly this class elsewhere (`assertContactHmacKeysNotDev`, alerting). The example env files set `false` explicitly, which is the only thing protecting it.
- Fix: default to `false` unless `NODE_ENV==='test'`; or require explicit `IMPORT_COMMIT_ENABLED` on any live deployment (fail boot if unset).

### M-2 HMAC key-rotation boot interlock is implemented but not wired
- Evidence: `missingKeyIds` (`lib/contactHmac.ts:41`) is referenced only by `import-core.test.ts`; `import_hmac_key_ids_in_use()` (0312) has no caller in `src`/`scripts`. CLAUDE.md "implemented is not wired".
- Exploit/impact: an operator drops an old key from `CONTACT_HMAC_KEYS`; every tombstone and block-list row written under it silently stops matching, so objectors ("לא ביקשתי") and previously invited people are re-invited. Silent un-block of the platform block list.
- Fix: call it in `main.ts` boot on the system pool (it is granted to `swenlly_system`), fail closed on any missing id; test by removing a key.

### M-3 Platform block list leaks 1 bit per address across tenants (oracle)
- Evidence: `import_blocked_hmacs` / `is_import_blocked` are callable by any tenant via `classifyBatch`; the rows API and counts merge classes into `not_invitable` (good), but `POST /api/subscribers/manual/preview` (`service.ts:605-612`) returns `class` for ONE address, is unmetered, and creates/deletes a batch each call.
- Exploit: tenant A picks an address X that is not in A's own subscribers/suppressions/tombstones (A knows these). `not_invitable` then means "X answered 'I never asked' to some tenant's import". Scripted at scale this enumerates which known addresses objected. HMAC keys never leave the app, so there is no offline leak; the oracle is the preview/import endpoints.
- Fix: rate-limit preview/import per tenant (and per day), return one indistinguishable class for already_on_list/not_invitable on preview, or have the owner-facing answer be only "can add / cannot add". Consider documenting this as accepted residual if the product needs the distinction.

## Low

- L-1 `purge`/`parseBatchJob` finalise (`service.ts:219-222`) UPDATE the batch to `staged` with no status guard; a purge that expired it mid-parse is overwritten and its rows resurrected until the next sweep. Add `AND status = 'parsing'` and roll back if 0 rows.
- L-2 Digest (`batchDigest`) binds counts, not the set of row ids: a swap of equal numbers (one row newly suppressed, another newly un-suppressed) passes `review_changed`. Include a hash of the sorted `new` row ids/HMACs.
- L-3 `csvExport.ts` (formula-safe, trigger regex covers leading whitespace/bidi/`= + - @ TAB CR`) has no production caller; the export route is not wired yet. Recheck when the export lands (also quote `'`-prefix for locale-specific formula leaders, and test with a hostile import row).
- L-4 `sniffDelimiter` counts delimiters in the first line including inside quotes; a crafted header changes the delimiter and shifts columns (owner sees it in the review; no security impact beyond confusion).
- L-5 `import.invite_skipped` audit on counting failure stores `err.message` (`sendMail.ts:~180`); keep it free of addresses (pg errors can echo values). Truncate/whitelist.
- L-6 `record_import_objection` is executable by the shared `swenlly_app` role for ANY bytea; only reachable through app code (no SQLi found), but a future SQLi anywhere lets one tenant poison the global block list. Consider restricting to a non-forgeable form or an audit row inside the function.

## Held (checked, no finding)
- IDOR/authz: every `:id` route is UUID-validated, filters `tenant_id = ctx.principal.tenantId` AND RLS; foreign id is 404 (AC-D2 extended). Tenant never comes from the body. No tenant roles exist (single owner), so no privilege-escalation surface.
- CSRF: `checkCsrf` runs on every state-changing verb in the kernel, covering the new POST/DELETE routes; `SameSite=Lax` plus `X-Swenlly-CSRF`.
- Commit while flag off: `startCommit` refuses before any state change; `commitBatchJob` is only enqueued by it; `sendMail` re-checks the flag at send time. Digest bypass: `reviewDigest` must be a string equal to the recomputed digest on `ready`, `commit` and manual add; stale is 409. `verbal` and missing attestation are 400 before writes. FOR UPDATE on batch serialises double-commit; job idempotency key and `status='committing'` guard re-entry.
- Manual add goes through the same markReady + startCommit gates.
- SECURITY DEFINER functions: `SET search_path = pg_catalog, public`, `REVOKE ALL FROM PUBLIC`, EXECUTE only to `swenlly_app` (key-id probe also `swenlly_system`); table has no grants; take HMACs, never plaintext; `purge_expired_contact_attempts` is invoker-rights under RLS. Residual: see M-3, L-6.
- HMAC: HMAC-SHA256, keys >=32 bytes enforced at parse, dev key refused on live at boot (`assertContactHmacKeysNotDev`), key never in DB; lookups try all keys. Gap is only M-2.
- Inbound: the auth gate (`pipeline.ts` step 2) quarantines any non-DMARC-pass message before `dispatch`, so `handleImportReply` is never reached with an unverified sender. Token intents also require `From == subscriber.email`. `operatorRelease` can never confirm (code and pin P4) and never feeds the platform block list. "Dispatch top" placement means no other handler mails an imported person; unreadable replies are audit-only. Residual: an operator releasing a spoofed "לא ביקשתי" suppresses the victim and counts toward the halt (safe direction, operator-gated).
- Interlock: system-pool 42501 is swallowed only at enqueue (`send.ts` SAVEPOINT) and the send-time check in `sendMailHandler` runs under `withTenant` for every non-allowlisted template regardless of enqueuer; invite re-checks flag/batch/pending/suppression/block list at send.
- Race commit/halt: `haltBatch` is guarded by status, `commitChunk` re-locks the batch row and stops when not `committing`; counters are `UPDATE ... RETURNING` in one tx; send-count failure cannot retry the mail.
- Upload: scanner rejects OLE, ZIP/OOXML, PDF, `.xls/.doc`, NUL in the first 8 KB without a UTF-16 BOM; decode order BOM, strict UTF-8, then Windows-1255; bidi/ZW characters stripped; csv-parse non-relaxed; cells are inert strings; raw cells nulled at `ready` (O12); filename never stored or used as a path. No zip is ever opened, so no zip-bomb path in Phase 1a (re-review at 1b XLSX).
- PII in logs: import code logs nothing; audit details carry counts, hashes and codes, not addresses (L-5 caveat).

## Must-fix before enabling commit
H-1, H-2, M-1, M-2. M-3 accept-or-fix decision from the founder.
