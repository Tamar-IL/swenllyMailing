# Red-team pass 4 — regression tests

Nine findings from `docs/review/31-red-team-pass4.md`, one file per finding, staged here
(outside every `npm test` glob) exactly as passes 2 and 3 staged theirs — so they survive the
session in which no fix exists yet, without turning the suite red for the team still building.

Run them from the repo root against a migrated template:

```
SWENLLY_TEST_TEMPLATE=<your template> npx tsx --test --test-concurrency=1 \
  docs/review/regressions/rt4/acceptance/*.test.ts
```

All nine are **RED at `ef86039`**, each for its own finding's reason (the assertion message names
it). They assert the corrected invariant, never the current behaviour — so a fix makes them pass
without editing them, and they move into `apps/api/test/acceptance/` unchanged when it lands, the
way the `RT2-*` and `RT3-*` files did.

| File | Finding | Severity |
|---|---|---|
| `RT4-01.forged-backlog-becomes-a-mailing-list.test.ts` | forged auth-results ⇒ bulk release ⇒ broadcast list | Critical |
| `RT4-02.release-stores-a-claimed-pass.test.ts` | `operator_release` + `request_dmarc='pass'` on one row | High |
| `RT4-03.header-corroboration-never-persists.test.ts` | the N-2 alarm can never clear | High |
| `RT4-04.sender-header-in-the-trusted-bucket.test.ts` | sender-written A-R header filed as provider evidence | High |
| ~~`RT4-05.users-policy-is-self-authorizing.test.ts`~~ | `tenant_member_read` is writable by its own reader | Medium — **moved, fix round 7B, green** |
| ~~`RT4-06.preauth-alert-never-escalates.test.ts`~~ | `detail.count` vs `detail.hourlyCount` | Medium — **moved, fix round 7B, green** |
| ~~`RT4-07.rate-counters-grow-forever.test.ts`~~ | unauthenticated, unswept counter growth | Medium — **moved, fix round 7B, green (amended in-file, disclosed)** |
| ~~`RT4-08.digest-hides-the-operator-release.test.ts`~~ | `releasedByOperator: 0`, hard-coded | Medium — **moved, fix round 7B, green** |
| `RT4-10.bulk-eligible-saturates.test.ts` | `eligible` is a sentinel, not a count | Low |
| File | Finding | Severity | Status |
|---|---|---|---|
| `RT4-01.forged-backlog-becomes-a-mailing-list.test.ts` | forged auth-results ⇒ bulk release ⇒ broadcast list | Critical | **Fixed, fix round 7A — moved to `apps/api/test/acceptance/`** |
| `RT4-02.release-stores-a-claimed-pass.test.ts` | `operator_release` + `request_dmarc='pass'` on one row | High | **Fixed, fix round 7A — moved to `apps/api/test/acceptance/`** |
| `RT4-03.header-corroboration-never-persists.test.ts` | the N-2 alarm can never clear | High | **Fixed, fix round 7A — moved to `apps/api/test/acceptance/`** |
| `RT4-04.sender-header-in-the-trusted-bucket.test.ts` | sender-written A-R header filed as provider evidence | High | **Fixed, fix round 7A — moved to `apps/api/test/acceptance/`** |
| `RT4-05.users-policy-is-self-authorizing.test.ts` | `tenant_member_read` is writable by its own reader | Medium | still staged here (backend-engineer scope) |
| `RT4-06.preauth-alert-never-escalates.test.ts` | `detail.count` vs `detail.hourlyCount` | Medium | still staged here (backend-engineer scope) |
| `RT4-07.rate-counters-grow-forever.test.ts` | unauthenticated, unswept counter growth | Medium | still staged here (backend-engineer scope) |
| `RT4-08.digest-hides-the-operator-release.test.ts` | `releasedByOperator: 0`, hard-coded | Medium | still staged here (backend-engineer scope) |
| `RT4-10.bulk-eligible-saturates.test.ts` | `eligible` is a sentinel, not a count | Low | still staged here (backend-engineer scope) |

RT4-05/06/07/08 moved, unchanged except RT4-07 (amended in-file with a disclosed reason — see
that file's own header), into `apps/api/test/acceptance/` as part of fix round 7B (backend).
`RT4-01..04` remain staged here for trust-safety's own fix round; `RT4-10` remains staged here
too (not part of either agent's fix round 7B scope).

RT4-09 (the operator CLIs' silent local-database fallback) has no regression file: it is a
process/shell-environment defect with no in-process seam to assert against. Its reproduction is
in the report, §RT4-09, and it was reproduced live during this pass — see the disclosure there.
