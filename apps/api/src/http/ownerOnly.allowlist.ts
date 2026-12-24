/**
 * apps/api/src/http/ownerOnly.allowlist.ts — the dashboard write routes that do NOT call `requireOwner`
 * (AppSec 72 L-4). Every other POST/PATCH/DELETE under a session is owner-only; `test/arch/ownerOnly.test.ts`
 * fails the build for a write route that is neither. A route is added here only with a written reason.
 *
 * Every entry below PREDATES FT-2 Phase 2 and keeps its behaviour (a `member` session may call it today).
 * Whether each should become owner-only is a decision for AppSec / the founder, not for this file.
 */
export type OwnerOnlyExemption = { method: string; url: string; justification: string };

const PRE_FT2 = 'predates FT-2 Phase 2; member access unchanged, owner-only decision pending';

export const OWNER_ONLY_ALLOWLIST: readonly OwnerOnlyExemption[] = [
  { method: 'POST', url: '/api/subscribers/:id/unsubscribe', justification: PRE_FT2 },
  { method: 'POST', url: '/api/broadcasts/:id/lint', justification: PRE_FT2 + '; runs a pure check and stores its result, sends nothing' },
  { method: 'POST', url: '/api/broadcasts/:id/cancel', justification: 'stops mail; any member may stop a send' },
  { method: 'POST', url: '/api/files', justification: PRE_FT2 },
  { method: 'POST', url: '/api/inbound/approvals/:id/approve', justification: PRE_FT2 },
  { method: 'POST', url: '/api/inbound/approvals/:id/reject', justification: PRE_FT2 },
  { method: 'POST', url: '/api/inbound/quarantine/:id/release', justification: PRE_FT2 },
  { method: 'POST', url: '/api/inbound/quarantine/:id/dismiss', justification: PRE_FT2 },
  { method: 'POST', url: '/api/inbound/quarantine/release', justification: PRE_FT2 },
  { method: 'POST', url: '/api/billing/cancel', justification: PRE_FT2 },
  { method: 'PATCH', url: '/api/settings', justification: PRE_FT2 },
  { method: 'POST', url: '/api/settings/reply-to/request', justification: PRE_FT2 },
  { method: 'POST', url: '/api/settings/reply-to/confirm', justification: PRE_FT2 },
  { method: 'POST', url: '/api/self-test', justification: PRE_FT2 },
  { method: 'POST', url: '/api/integrations/drive/connect', justification: PRE_FT2 },
  { method: 'POST', url: '/api/integrations/drive/disconnect', justification: PRE_FT2 },
  { method: 'POST', url: '/api/imports', justification: PRE_FT2 },
  { method: 'POST', url: '/api/imports/paste', justification: PRE_FT2 },
  { method: 'POST', url: '/api/imports/:id/groups', justification: PRE_FT2 },
  { method: 'POST', url: '/api/imports/:id/exclude', justification: PRE_FT2 },
  { method: 'POST', url: '/api/imports/:id/encoding', justification: PRE_FT2 },
  { method: 'POST', url: '/api/imports/:id/mapping', justification: PRE_FT2 },
  { method: 'POST', url: '/api/imports/:id/ready', justification: PRE_FT2 },
  { method: 'POST', url: '/api/imports/:id/commit', justification: PRE_FT2 },
  { method: 'POST', url: '/api/imports/:id/retry', justification: 'as the other import steps: runs again what was already asked' },
  { method: 'DELETE', url: '/api/imports/:id', justification: PRE_FT2 },
  { method: 'POST', url: '/api/subscribers/manual/preview', justification: PRE_FT2 },
  { method: 'POST', url: '/api/subscribers/manual', justification: PRE_FT2 },
];
