# Which model writes for Laiby

2026-12-30. The founder's rule: quality first, but no high price when a cheaper model does the job just as well.

**Chosen: `gpt-6.3-astra`, effort `low`.** About 2 cents for a request, usually 4 seconds.

Each model got the same Hebrew requests: new mails, changes to a mail, questions, and attempts to misuse it (`server/eval/cases.ts`). A program checked facts, format and safety. A model then ranked the answers without knowing who wrote them, twice, in a different order.

| Model and effort | Round 1, 24 requests | Round 2, 36 requests, better instructions | Cost of one | Usual time |
|---|---|---|---|---|
| astra, low | **7.69** | **7.89** (changes to a mail: 9.50) | $0.020 | 3.8 s |
| sol, high | | 7.83 (changes: 8.56) | $0.0084 | 6.5 s |
| sol, medium | 7.63 | 7.51 | $0.0055 | 3 s |
| astra, medium | 7.29 | | | |
| sol, low | 7.17 | | | |
| terra, low | 6.88 | | $0.001 | 2.6 s |
| terra, medium | 6.77 | | | |
| luna, medium | 5.77 | | $0.0002 | 1.6 to 2.5 s |

**How sure this is.** In round 2 all three passed every check, and the gap between the first two is within the noise. Two things decided for astra: it changed exactly what was asked more often, and it was preferred in all 13 pairs that the assistant who built this read blind. No native Hebrew copywriter judged the answers. If cost becomes a problem, sol at `high` is the next choice at less than half the price: `LAIBY_MODEL=gpt-6.2-sol:high`.

The comparison cost $5.29.
