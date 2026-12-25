/**
 * apps/api/src/http/reviewNone.allowlist.ts — the ONLY state-changing routes on a broadcast,
 * template, group or import that may declare `review: { none }` (doc 20 section 4.1, N8).
 *
 * Every other owner commit that names one of those resources must be review-bound
 * (`review: 'digest'`): the owner commits exactly what their screen rendered. A route is added here
 * only with a written reason, in a reviewed diff (CODEOWNERS: architect). `test/arch/review.test.ts`
 * fails the build when a `none` route that carries such an id is not listed, and is shown to fail
 * with a fixture route that is not.
 */
export type ReviewNoneEntry = { method: string; url: string; justification: string };

export const REVIEW_NONE_ALLOWLIST: readonly ReviewNoneEntry[] = [
  { method: 'POST', url: '/api/broadcasts/:id/cancel', justification: 'stops mail; nothing was reviewed' },
  { method: 'DELETE', url: '/api/broadcasts/:id/send-lock', justification: 'releases a lock; commits no content' },
  { method: 'PATCH', url: '/api/broadcasts/:id', justification: 'the owner edits their own draft; the database bumps the version and drops lint, acknowledgement and lock' },
  { method: 'POST', url: '/api/broadcasts/:id/lint', justification: 'runs and stores the filter lint; commits no content and sends nothing' },
  { method: 'DELETE', url: '/api/templates/:id', justification: 'removes owner data; no content is committed' },
  { method: 'PATCH', url: '/api/templates/:id', justification: 'the owner edits their own template text; lint runs at save and nothing is sent' },
  { method: 'POST', url: '/api/templates/:id/use', justification: 'creates a new DRAFT copy; nothing is sent and the template is untouched' },
  { method: 'POST', url: '/api/groups/:id/archive', justification: 'removes a group from selection; no content is committed' },
  { method: 'DELETE', url: '/api/groups/:id', justification: 'removes owner data; subscribers stay on the list' },
  { method: 'PATCH', url: '/api/groups/:id', justification: 'renames the owner\'s own group; no recipient changes' },
  { method: 'POST', url: '/api/groups/:id/members/preview', justification: 'read-only preview of a membership change; commits nothing' },
  { method: 'POST', url: '/api/imports/:id/groups', justification: 'edits a STAGED batch; the ready digest binds the result and nothing is imported' },
  { method: 'POST', url: '/api/imports/:id/exclude', justification: 'edits a STAGED batch; the ready digest binds the result and nothing is imported' },
  { method: 'POST', url: '/api/imports/:id/encoding', justification: 'edits a STAGED batch; the ready digest binds the result and nothing is imported' },
  { method: 'POST', url: '/api/imports/:id/mapping', justification: 'edits a STAGED batch; the ready digest binds the result and nothing is imported' },
  { method: 'POST', url: '/api/imports/:id/retry', justification: 'only a STALLED batch: runs again the step the owner already approved, on the same digest; nothing new is decided' },
  { method: 'POST', url: '/api/groups/:id/rule', justification: 'sets the rule of the owner\'s own group; the send review shows and binds the resulting list' },
  { method: 'POST', url: '/api/groups/:id/refresh', justification: 're-applies a rule already set; the send review binds the resulting list' },
  { method: 'POST', url: '/api/broadcasts/:id/ready', justification: 'asks an owner to look at a draft; approves and sends nothing' },
  { method: 'POST', url: '/api/broadcasts/:id/return', justification: 'gives a draft back to whoever prepared it; commits no content' },
  { method: 'POST', url: '/api/broadcasts/:id/test-to-me', justification: 'a test reaches only the address of the person who asked; nothing is committed to recipients' },
  { method: 'POST', url: '/api/broadcasts/:id/duplicate', justification: 'creates a new DRAFT copy; nothing is sent' },
  { method: 'POST', url: '/api/broadcasts/:id/resend-missed', justification: 'creates a new DRAFT; nothing is sent' },
  { method: 'PATCH', url: '/api/campaigns/:id', justification: 'the private name and the folder; neither is content, and nothing the readers get changes' },
  { method: 'PATCH', url: '/api/automations/:id', justification: 'edits an automation that is OFF; turning it on is review-bound' },
  { method: 'POST', url: '/api/automations/:id/steps', justification: 'adds a step to an automation that is OFF; turning it on is review-bound' },
  { method: 'POST', url: '/api/automations/:id/duplicate', justification: 'creates a copy that is OFF and has nobody in it; the original is only read' },
  { method: 'POST', url: '/api/automations/:id/steps/:stepId/duplicate', justification: 'adds a copy of a step to an automation that is OFF; turning it on is review-bound' },
  { method: 'PATCH', url: '/api/automations/:id/steps/:stepId', justification: 'changes a step of an automation that is OFF; turning it on is review-bound' },
  { method: 'DELETE', url: '/api/automations/:id/steps/:stepId', justification: 'removes a step nobody received from an automation that is OFF' },
  { method: 'POST', url: '/api/automations/:id/pause', justification: 'stops mail; nothing was reviewed' },
  { method: 'DELETE', url: '/api/automations/:id', justification: 'removes an automation that is OFF and never sent anything' },
  { method: 'PATCH', url: '/api/pictures/:id', justification: 'renames the owner\'s own picture; messages keep the words they were written with' },
  { method: 'DELETE', url: '/api/pictures/:id', justification: 'takes a picture out of the library; every message that has it keeps it' },
  { method: 'PATCH', url: '/api/files/:id', justification: 'renames a file or moves it in or out of the list; links and request addresses are untouched' },
  { method: 'POST', url: '/api/files/:id/approve', justification: 'publishes one file whose bytes cannot change after the upload; only its name and place on the list can, and only by an owner' },
  { method: 'POST', url: '/api/imports/:id/retry', justification: 'runs again a step the owner already asked for, after its job stopped; nothing new is decided' },
  { method: 'DELETE', url: '/api/imports/:id', justification: 'cancels a staging batch; no subscriber is added' },
];
