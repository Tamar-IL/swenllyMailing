-- 0315_outbound_sends_import_batch.sql — FT-2 Phase 1a, decision R2 (docs/review/62).
--
-- The delivery-event path must increment the import batch's counters (bounces, complaints) and
-- evaluate the halt. `outbound_sends.subscriber_id` is `ON DELETE SET NULL`, so a bounce or a
-- complaint that arrives AFTER the 7-day AC-S5 purge of the PENDING subscriber would lose its
-- batch. The batch id is therefore kept on the send-log row itself.
--
-- No ON DELETE action: the batch row outlives the send (a committed batch is retained to the consent
-- retention, a never-sent one has no send rows), and `outbound_sends` is append-only — a SET NULL
-- cascade would be an UPDATE that its own trigger refuses.
ALTER TABLE outbound_sends
  ADD COLUMN import_batch_id uuid,
  ADD CONSTRAINT outbound_sends_import_batch_fkey
    FOREIGN KEY (tenant_id, import_batch_id) REFERENCES import_batches (tenant_id, id);
CREATE INDEX outbound_sends_by_import_batch ON outbound_sends (tenant_id, import_batch_id)
  WHERE import_batch_id IS NOT NULL;
