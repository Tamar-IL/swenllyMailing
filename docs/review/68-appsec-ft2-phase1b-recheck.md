# 68: AppSec re-gate, FT-2 Phase 1b (XLSX fix 6d7fd99 and import API 975a296)

**Verdict: GO for `IMPORT_XLSX_ENABLED`.** No Critical, High or Medium findings.

**Not run:** the DB-backed acceptance suites, and live HTTP probing.

## H-1: closed
- The total-character cap counts `value.length` after the shared string is dereferenced. It is checked per cell in the `case 'c'` close handler, for shared, inline and numeric cells alike.
- It runs inside the worker. The parser also has its own 10M default, so a caller that passes no limit is still capped.
- Reproducer `adv3.ts`, 20,000 rows (a 5.4 MB zip that expands to 1 GB):
  - before the fix: accepted;
  - after the fix: refused with `xlsx_limit` in 216 ms, main-process RSS 417 MB.
- `import-xlsx` unit tests: 32/32 pass.
- `IMPORT_MAX_TOTAL_CHARS` is a free integer. Raising it re-opens the memory ceiling, so keep the default.

## L-1 to L-4: confirmed
| Item | Finding |
|---|---|
| L-1 | Parse jobs run one at a time (`worker.ts:303`). |
| L-2 | Uploads are capped at 30 per tenant per hour on the injected clock. The count-then-insert is not serialised, so a burst can overshoot slightly (Info). |
| L-3 | A refused file no longer returns a misleading 413. |
| L-4 | `engines.node` is `>=22.2`. |

## New routes in 975a296: nothing exploitable
- **Authz / IDOR:**
  - Every `:id` route goes through `loadBatch(tenantId, id)`, with `FOR UPDATE` on the mutating ones.
  - Every `rowNo` query is scoped to tenant, batch and row.
  - Cross-tenant ids return 404.
- **`q` search:** a bound parameter, escaped with `likeEscape` and `ESCAPE '\'`. Capped at 100 characters and scoped to the batch.
- **Digest integrity:**
  - Excluding a row recounts and refreshes `rows_fingerprint`.
  - The group ticks live inside the bound mapping.
  - `markReady` and `startCommit` both recount and compare the owner's digest.
  - No mutation is allowed after `ready`.
  - No stale-digest or bypass path was found.
- **Encoding override:**
  - Accepts only two values, only for CSV, only in staged or mapped state.
  - Re-decodes in pages and resets the mapping, so the owner remaps.
  - Errors are 409s.
  - Cost is bounded by the row and character caps.
- **Content-Length cap:** an early reject only. Chunked uploads are still bounded by the route's `bodyLimit`. The real per-type cap is applied after classification, so spoofing `kind` can only lower the caller's own limit.
- **Sample cells:**
  - Only `GET /imports/:id` returns them: 3 rows, cut to 80 characters, only while staged or mapped.
  - They are tenant-scoped and need a session.
- **INV-AI-2:**
  - Request logging is disabled, so a `?q=` value is not logged.
  - Audit records and error responses carry no cell data.

## Low / Info (non-blocking)
1. A huge `?page=` on `GET /rows` probably causes an OFFSET overflow and a 500. Clamp it.
2. No `Cache-Control: no-store` on `/api/imports/*`, whose responses carry subscriber PII. Add it.
3. Re-decoding is lossy for cells that were already NFC-normalised or trimmed. A cp1255 file with niqqud may round-trip imperfectly (correctness, not security).
4. The filename is sanitised and rendered escaped. No `innerHTML` anywhere in the web app.
