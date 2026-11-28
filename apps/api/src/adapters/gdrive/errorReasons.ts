/**
 * apps/api/src/adapters/gdrive/errorReasons.ts -- the machine tokens of a Google error body, read from
 * BOTH envelopes (R19-1 / R19-3; RT9-01, RT9-03).
 *
 *   legacy  { error: { errors: [{ reason: 'domainPolicy' }] } }
 *   modern  { error: { status: 'PERMISSION_DENIED', details: [{ '@type': '...ErrorInfo', reason: 'SHARING_DISABLED_BY_ADMIN' }] } }
 *
 * Only short identifier-shaped tokens are returned (never prose, never anything an address could
 * hide in), so the list is safe to carry in a typed error's `detail` and to compare to an allowlist.
 * Google's own vocabulary only: no value here is derived from the recipient.
 */
export type GoogleErrorBody = {
  error?: {
    code?: number; message?: string; status?: string;
    errors?: { reason?: string; message?: string }[];
    details?: { reason?: unknown }[];
  };
};

const TOKEN = /^[A-Za-z_]{1,64}$/;

export function googleErrorTokens(body: GoogleErrorBody): string[] {
  const e = body.error;
  const raw: unknown[] = [
    ...(Array.isArray(e?.errors) ? e!.errors!.map((x) => x?.reason) : []),
    e?.status,
    ...(Array.isArray(e?.details) ? e!.details!.map((d) => d?.reason) : []),
  ];
  return [...new Set(raw.filter((r): r is string => typeof r === 'string' && TOKEN.test(r)))];
}
