# Red-team pass 5 — regression tests (customer-connected Google Drive tier)

Seven findings from `docs/review/33-red-team-drive.md`, one file per finding, staged here
(outside every `npm test` glob) exactly as passes 2–4 staged theirs.

Run them from the repo root against a migrated template:

```
SWENLLY_TEST_TEMPLATE=<your template> npx tsx --test --test-concurrency=1 \
  docs/review/regressions/rt5/acceptance/*.test.ts
```

All seven are **RED at `5e21580`** (the merge of the Drive backend), each for its own finding's
reason — the assertion message names it. They assert the corrected invariant, never the current
behaviour, so a fix makes them pass without editing them and they move into
`apps/api/test/acceptance/` unchanged when it lands.

| File | Finding | Severity |
|---|---|---|
| `RT5-01.disconnect-still-shares-into-the-owners-drive.test.ts` | after disconnect + revoke, a NEW recipient is still granted access inside the ex-customer's Drive | High |
| `RT5-02.disconnected-drive-file-is-undeliverable.test.ts` | …and once the token cache is cold, that file is permanently undeliverable — no fallback, no refusal, no alert | High |
| `RT5-03.swap-keeps-the-old-refresh-token.test.ts` | connecting a second Google account never revokes or destroys the first one's refresh token; a retired account still mints tokens | High |
| `RT5-04.owner-deleted-object-never-recovers.test.ts` | the owner deletes the object from their own Drive ⇒ permanent, silent delivery failure despite our own canonical bytes | High |
| `RT5-05.full-drive-stalls-delivery-silently.test.ts` | `storageQuotaExceeded` is classified as a rate limit ⇒ retry loop, no degrade, no owner notice, no fallback | High |
| `RT5-06.fallback-never-alerts.test.ts` | `integration.drive_unavailable` / `integration.drive_degraded` / `markAccountDegraded` are declared and never executed | Medium |
| `RT5-07.invented-google-identity.test.ts` | no `id_token` ⇒ `external_account_id = randomUUID()` ⇒ the one-tenant-per-Google-account index protects nothing | Medium |

RT5-01/02 and RT5-05/06 share root causes; fixing one of each pair does not turn the other green.

Two findings in the report carry no regression file: the `/settings?drive=connected` toast spoof
(a client-only, closed-enum cosmetic state with no server seam) and the residual list in §5 of the
report, which names design gaps rather than reproducible behaviours.
