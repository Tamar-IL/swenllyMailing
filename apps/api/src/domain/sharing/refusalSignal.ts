/**
 * apps/api/src/domain/sharing/refusalSignal.ts -- R19-1 / RT9-01: repeated refusal is an ACCOUNT signal.
 *
 * A 403 on `permissions.create` whose reason is not account-level is a per-recipient outcome (R18-1:
 * the recipient is untrusted inbound email, so one requester must never be able to degrade an owner's
 * Drive). But an account that refuses EVERY recipient for a reason nobody listed (a new Google reason,
 * the modern envelope, a file above the attachment limit) would otherwise look healthy, page nobody
 * and have the digest blame the recipients. Several UNRELATED requesters refused inside a day is
 * evidence no single requester controls: the operator is paged and the owner's digest says the Drive
 * itself is refusing. The account is NOT degraded (R18-1 stands).
 */
export const DRIVE_REFUSAL_THRESHOLD = 3;
export const DRIVE_REFUSAL_WINDOW_MS = 24 * 60 * 60 * 1000;
