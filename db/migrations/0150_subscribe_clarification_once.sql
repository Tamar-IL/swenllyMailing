-- 0150_subscribe_clarification_once.sql — nice-to-have 4b (`docs/review/26-code-review-2.md`,
-- code review pass 2).
--
-- `domain/subscribe/confirm.ts#sendClarificationOnce` decides "have we already sent this
-- subscriber the D6 clarification mail" by COUNTING `audit_log` rows
-- (`action = 'subscribe.clarification_sent'`) for that subscriber. Under a genuine race — two
-- inbound pipeline runs processing two near-simultaneous ambiguous replies for the SAME
-- subscriber — both can read `countAudit(...) === 0` before either's `audit()` write commits, so
-- both proceed and both write a `subscribe.clarification_sent` row. The append-only trigger on
-- `audit_log` (0004/0009's own family of triggers) means that duplicate can never be corrected
-- after the fact.
--
-- NOT a functional defect: the actual MAIL stays deduplicated regardless, by
-- `enqueueMail`'s `clarify:<subscriberId>` idempotency key
-- (`jobs_idempotency`, migration 0004) — a genuine concurrent race means the first job cannot
-- have reached `done` yet (the one case that key's PARTIAL index does not protect, per
-- `docs/lessons.md`'s C-2 follow-up row), so the second `enqueue` is a clean no-op. The residual
-- is purely a duplicate append-only bookkeeping row.
--
-- THE FIX: the SAME mechanism every genuine "once" guarantee in this codebase already uses —
-- `INSERT ... ON CONFLICT DO NOTHING`, the ROWCOUNT of which is the authoritative "did I win"
-- signal — applied to a small DEDICATED table rather than bolting a one-action-only UNIQUE
-- constraint onto the general-purpose, multi-action `audit_log`. `PRIMARY KEY (tenant_id,
-- subscriber_id)` is the "once, ever, per subscriber" guarantee; `sendClarificationOnce` swaps its
-- `countAudit(...) === 0` read for this table's insert-rowcount, and only writes the
-- `subscribe.clarification_sent` audit row (still evidence, still append-only, unchanged) when it
-- actually won the race.
--
-- CLASS: TENANT (tenant_id NOT NULL). RLS + FORCE + tenant_isolation come from
-- db/policies/rls.sql, which this migration's companion edit adds it to, in the same commit
-- (architecture §8). swenlly_system gets NO grant: this table is written only from the dispatch
-- stage, inside withTenant(), exactly like `consent_records`/`suppressions`.

CREATE TABLE subscribe_clarification_sent (
  tenant_id     uuid NOT NULL REFERENCES tenants (id) ON DELETE CASCADE,
  subscriber_id uuid NOT NULL,
  sent_at       timestamptz NOT NULL,
  PRIMARY KEY (tenant_id, subscriber_id),
  -- Composite on tenant_id, exactly like consent_records (0005): a plain subscriber_id-only FK
  -- would let this row reference a subscriber in a DIFFERENT tenant than the one it claims —
  -- test/arch/rls.test.ts's "every FK between two strictly tenant-scoped tables includes
  -- tenant_id" gate fails the build on a plain FK here, on purpose.
  FOREIGN KEY (tenant_id, subscriber_id) REFERENCES subscribers (tenant_id, id) ON DELETE CASCADE
);

COMMENT ON TABLE subscribe_clarification_sent IS
  'Nice-to-have 4b: one row per subscriber who has ever been sent the D6 clarification mail — '
  'the PRIMARY KEY is the rowcount-guarded "once, ever" guarantee sendClarificationOnce reads, '
  'replacing a racy audit_log COUNT.';
