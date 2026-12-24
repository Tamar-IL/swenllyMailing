/**
 * apps/api/src/http/editorAccess.ts — everything an editor (`tenant_role` 'member') may reach. The kernel refuses any other
 * session route with 403 `owner_only`, READS INCLUDED, before its handler runs, so a new route is the owner's until somebody
 * adds it here with a reason. The owner may reach everything.
 *
 * The rule (founder, 2026-12-24): an editor PREPARES. They do not send, approve, export, or change consent, the audience,
 * settings, money or the team. Two consequences that are easy to miss:
 *   - changing who is in a group is the owner's: an active automation writes to people the moment they join one;
 *   - stopping mail (cancel, pause) is the owner's too: it undoes something the owner approved, and cannot be undone.
 *
 * `test/arch/editorAccess.test.ts` pins the lines that may never appear here; `acceptance/TEAM.route-walk.test.ts` calls every
 * route in the manifest as an editor.
 */
export type EditorRoute = { method: 'GET' | 'POST' | 'PATCH' | 'DELETE'; url: string; why: string };

const SHELL = 'the shell of every screen';
const SEE = 'an editor writes for these people and needs to see what was sent and to whom; reading only';
const DRAFT = 'prepares a draft; only the owner can send it';

export const EDITOR_READS: readonly EditorRoute[] = [
  { method: 'GET', url: '/api/auth/me', why: SHELL },
  { method: 'GET', url: '/api/businesses', why: 'their own memberships' },
  { method: 'GET', url: '/api/heartbeat', why: SHELL },
  { method: 'GET', url: '/api/notices', why: 'the bell; the server leaves out what only an owner can act on' },
  { method: 'GET', url: '/api/home', why: 'the home screen; the server leaves out what only an owner can act on' },
  { method: 'GET', url: '/api/activity', why: SEE },
  { method: 'GET', url: '/api/activity/messages/:id', why: SEE },
  { method: 'GET', url: '/api/subscribers', why: SEE },
  { method: 'GET', url: '/api/subscribers/:id', why: SEE },
  { method: 'GET', url: '/api/subscribers/history', why: SEE },
  { method: 'GET', url: '/api/subscribers/cleanup', why: 'numbers only' },
  { method: 'GET', url: '/api/subscriber-fields', why: 'the owner\'s fields can be used in the words of a draft' },
  { method: 'GET', url: '/api/group-suggestions', why: 'numbers only; making a group of one is the owner\'s' },
  { method: 'GET', url: '/api/groups', why: 'choosing the audience of a draft' },
  { method: 'GET', url: '/api/groups/:id', why: 'choosing the audience of a draft' },
  { method: 'GET', url: '/api/groups/:id/members', why: SEE },
  { method: 'GET', url: '/api/group-rules/options', why: 'the names a smart group\'s conditions are said with; names only' },
  { method: 'GET', url: '/api/broadcasts', why: DRAFT },
  { method: 'GET', url: '/api/broadcasts/:id', why: DRAFT },
  { method: 'GET', url: '/api/broadcasts/:id/review', why: 'the editor loads a draft from here' },
  { method: 'GET', url: '/api/broadcasts/:id/preview', why: DRAFT },
  { method: 'GET', url: '/api/campaigns', why: DRAFT },
  { method: 'GET', url: '/api/test-sends/:id', why: 'whether a test they asked for went out; the handler shows an editor only their own' },
  { method: 'GET', url: '/api/pictures', why: 'choosing a picture for a draft' },
  { method: 'GET', url: '/api/pictures/:id', why: 'choosing a picture for a draft' },
  { method: 'GET', url: '/api/pictures/:id/image', why: 'choosing a picture for a draft' },
  { method: 'GET', url: '/api/brand', why: 'a new draft starts with the look of the business' },
  { method: 'GET', url: '/api/design-gallery', why: DRAFT },
  { method: 'GET', url: '/api/design-gallery/preview', why: DRAFT },
  { method: 'GET', url: '/api/templates', why: DRAFT },
  { method: 'GET', url: '/api/templates/:id', why: DRAFT },
  { method: 'GET', url: '/api/templates/:id/preview', why: DRAFT },
  { method: 'GET', url: '/api/automations', why: DRAFT },
  { method: 'GET', url: '/api/automations/:id', why: DRAFT },
  { method: 'GET', url: '/api/automations/:id/trial', why: 'shows what would happen to one person; writes and sends nothing' },
  { method: 'GET', url: '/api/files', why: 'choosing a file for a draft' },
  { method: 'GET', url: '/api/files/:id', why: 'choosing a file for a draft' },
  { method: 'GET', url: '/api/files/:id/recipients', why: SEE },
  { method: 'GET', url: '/api/file-log', why: SEE },
  { method: 'GET', url: '/api/reports', why: 'results of what they wrote' },
  { method: 'GET', url: '/api/sending-capacity', why: 'numbers only, on the report they may read' },
  { method: 'GET', url: '/api/settings', why: 'the footer and sender the draft is shown with' },
];

export const EDITOR_WRITES: readonly EditorRoute[] = [
  { method: 'POST', url: '/api/broadcasts', why: DRAFT },
  { method: 'PATCH', url: '/api/broadcasts/:id', why: DRAFT + '; an edit drops the owner\'s review of it, and anything past a draft is refused' },
  { method: 'POST', url: '/api/broadcasts/:id/lint', why: 'runs a check and stores its result; sends nothing' },
  { method: 'POST', url: '/api/broadcasts/:id/duplicate', why: DRAFT },
  { method: 'POST', url: '/api/broadcasts/:id/test-to-me', why: 'a test of a draft to the address they sign in with; it takes no address, so it can reach nobody else' },
  { method: 'POST', url: '/api/broadcasts/:id/ready', why: 'asks the owner to look at a draft; permits nothing' },
  { method: 'PATCH', url: '/api/campaigns/:id', why: 'the private name and the folder; no reader sees either' },
  { method: 'POST', url: '/api/pictures', why: 'adds a picture for a draft; it reaches nobody until the owner sends it' },
  { method: 'PATCH', url: '/api/pictures/:id', why: 'the name and words kept in the library; messages keep the words they were written with' },
  { method: 'POST', url: '/api/design/from-text', why: 'a pure conversion; stores nothing' },
  { method: 'POST', url: '/api/templates', why: 'prepares a template; sends nothing' },
  { method: 'PATCH', url: '/api/templates/:id', why: 'prepares a template; drafts already made from it do not change' },
  { method: 'POST', url: '/api/templates/:id/use', why: DRAFT },
  { method: 'POST', url: '/api/files', why: 'stores a file that waits: no link and no request address exist until an owner approves it or sends a message with it' },
  { method: 'POST', url: '/api/automations', why: 'created switched off; only the owner switches it on, after a review' },
  { method: 'PATCH', url: '/api/automations/:id', why: 'refused while it is on; switching on needs a fresh review by the owner' },
  { method: 'POST', url: '/api/automations/:id/steps', why: 'refused while it is on; switching on needs a fresh review by the owner' },
  { method: 'PATCH', url: '/api/automations/:id/steps/:stepId', why: 'refused while it is on; switching on needs a fresh review by the owner' },
  { method: 'DELETE', url: '/api/automations/:id/steps/:stepId', why: 'refused while it is on, and for a message anybody received' },
  { method: 'POST', url: '/api/account/language', why: 'their own screen language' },
  { method: 'POST', url: '/api/businesses/switch', why: 'moves their own session between their own businesses' },
  { method: 'POST', url: '/api/businesses/join', why: 'accepts an invitation sent to their own address' },
  { method: 'POST', url: '/api/notices/seen', why: 'marks their own bell as read' },
];

const ALLOWED = new Set([...EDITOR_READS, ...EDITOR_WRITES].map((r) => `${r.method} ${r.url}`));
export const editorMay = (method: string, url: string): boolean => ALLOWED.has(`${method} ${url}`);
