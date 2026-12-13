# 67 — AppSec gate: FT-2 Phase 1b (XLSX import)

Commits f77c91f, 70ab8f8, 662386d. **Verdict: NO-GO for `IMPORT_XLSX_ENABLED` until H-1 is fixed.** Everything else held.

## HIGH
**H-1 — Output amplification through shared-string reuse.** Confirmed with a fixture.
- **Where:** `parseXlsx.ts:158-213` (readSheet), `:76-97` (shared strings), `parseIsolated.ts:16` (`postMessage` of the whole table).
- **What is capped today:** each cell (1000 chars), the shared-string pool (50M chars), and the row and column counts. Nothing caps the total characters in the emitted table.
- **Attack:** a ~5.4 MB XLSX with 20k rows × 50 columns, where every cell references one 1 KB shared string. It parsed in 4.7 s and was accepted, producing 1.0e9 chars; main-process RSS reached 1.3 GB.
- **Ceiling:** the 10 MB cap allows about 2e9 chars, and the 50k-row cap about 2.5e9. That is about 200× the amplification CSV allows.
- **Impact:** the table then goes through `JSON.stringify` into a ~1 GB jsonb insert. Any tenant can OOM-kill the shared API. The worker's heap cap does not help, because the worker holds only references.
- **Fix:**
  - In the worker, keep a running total of emitted characters, counting the resolved shared-string length at each use.
  - Above a configurable cap of about 10–20M chars, throw `xlsx_limit`.
  - Add a regression test using this fixture, and check that it fails once with the cap removed.

## LOW
- **L-1:** parse-job concurrency is not bounded for memory. Each XLSX worker can hold up to 100 MB of inflated buffer outside `resourceLimits`, plus its 256 MB heap. Confirm or bound the `import_parse` concurrency. (Not verified.)
- **L-2:** a CSV of 5–10 MB is buffered and only then refused with 413. No batch row is written and it needs a valid session, so this is acceptable. An optional upload rate limit would close it.
- **L-3:** with the flag off, an 8 MB valid XLSX gets 413 `file_too_large` instead of `unsupported_type`. UX and consistency only.
- **L-4:** `crc32` from `node:zlib` needs Node 22.2 or later. Tighten `engines` to `>=22.2`. On older Node it fails closed today.
- **L-5:** `unescapeX` runs twice, so `_x005F_x0041_` decodes to "A". Harmless: it does not bypass the NUL refusal.

## Passed (attacked and held)
- **Zip bombs:**
  - The 100 MB total budget and the per-entry cap of max(1 MB, 100× compressed) are enforced on actual output through `maxOutputLength`.
  - Overlapping and quoted-overlap entries fail: only about 5 named entries are inflated, and the budget is cumulative.
  - The 1000-entry cap is read from the EOCD before the directory walk.
- **Other zip tricks:** ZIP64 sentinels, multi-disk archives, encryption, duplicate names, NUL in names, and out-of-range offsets are refused. Lying local headers and data descriptors are ignored. CRC and size are verified.
- **Part names:** names are never extracted to disk, `..` is rejected, and matching is case-sensitive so case tricks fail closed.
- **Relationships:** external relationships and non-worksheet relationship types are refused.
- **XML:** DOCTYPE is refused, so there is no entity expansion. Deep nesting, huge attribute counts and 15M empty rows were each refused or handled within the timeout.
- **Encrypted files and macros:** encrypted OOXML (OLE) and macro parts are refused.
- **Polyglots:** the type is decided by the leading magic bytes.
- **Text safety:**
  - NUL is refused, including `_x0000_`.
  - Lone surrogates become U+FFFD.
  - Controls and bidi characters are stripped.
- **CSV injection:** `safeCell` neutralises it on export. This is defence in depth; no importer-row export path exists yet.
- **Every entrance:**
  - The only caller of `parseXlsxIsolated` is `parseBatchJob`.
  - `parseBatchJob` re-checks the flag.
  - The worker has a heap cap and is terminated on timeout.
  - The upload route only reads the zip directory, and that read is bounded.
- **INV-AI-2:** holds. Parser errors are fixed codes only, the import domain has no logger calls, and audit carries only counts and codes.

## Not verified
Queue concurrency, real Excel/LibreOffice files, Postgres behaviour at the H-1 scale, and the prod proxy body limits.
