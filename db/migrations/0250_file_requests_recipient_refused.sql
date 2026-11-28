-- 0250_file_requests_recipient_refused.sql -- R18-1 / RT8-02 (`docs/design/13-orchestrator-decisions.md`
-- Round 18; `docs/review/38-red-team-drive-pass4.md`).
--
-- A 403 on Drive's `permissions.create` names the RECIPIENT, and the recipient is untrusted inbound
-- email. It is a property of that one request, never of the owner's account: it is recorded here, on
-- the request, and the owner's digest counts it ("N recipients could not be shared from your Drive").
-- A timestamp (NULL = not refused), stamped from the injected clock by the sharing engine -- not the
-- row's `created_at`, which is the database's `now()` -- so the digest window reads the SAME clock the
-- value was written on (CLAUDE.md §3, "one clock"). Not a new value of `file_request_state`: the request's own state machine (granted /
-- denied) is unchanged -- the same row may still end `granted` (another lane carried it) -- and a
-- new enum label would need the two-file split 0210 documents.
ALTER TABLE file_requests
  ADD COLUMN recipient_refused_at timestamptz;

COMMENT ON COLUMN file_requests.recipient_refused_at IS
  'R18-1: when the storage provider refused to share with THIS requester (a per-recipient 403). Never an account condition.';
