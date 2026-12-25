/**
 * apps/api/src/http/editorAccess.ts — everything a person who is NOT an owner may reach. The kernel refuses any other session
 * route with 403, READS INCLUDED, before its handler runs, so a new route is the owner's until somebody adds it here with a
 * reason. The owner may reach everything. A role or an area this file does not know reaches nothing.
 *
 *   editor (`tenant_role` 'member')   EDITOR_READS and EDITOR_WRITES
 *   editor limited to areas           the same lists, only the lines of those areas: it can narrow and never add
 *   viewer                            VIEWER_ROUTES: figures and reports, and nobody's address
 *   bookkeeper                        BOOKKEEPER_ROUTES: the plan and what was used of it
 *
 * The rule for an editor (founder, 2026-12-24): an editor PREPARES. They do not send, approve, export, or change consent, the
 * audience, settings, money or the team. Two consequences that are easy to miss:
 *   - changing who is in a group is the owner's: an active automation writes to people the moment they join one;
 *   - stopping mail (cancel, pause) is the owner's too: it undoes something the owner approved, and cannot be undone.
 *
 * Reaching a route is half of it: a report also NAMES people. Whoever may not see the list of subscribers gets the same report
 * without them (`seesPeople`). `acceptance/TEAM.roles.test.ts` reads every answer each role can get and looks for the addresses.
 *
 * `test/arch/editorAccess.test.ts` pins the lines that may never appear here; `acceptance/TEAM.route-walk.test.ts` calls every
 * route in the manifest as an editor.
 */
import type { Area, Standing } from '../domain/team/roles.ts';

export type RoleRoute = { method: 'GET' | 'POST' | 'PATCH' | 'DELETE'; url: string; why: string };
/**
 * `area`: any one of these opens the line for a limited editor. `people`: its answer names subscribers, so that area is needed too.
 * `message`: the line is about one message, which is a mailing or a step of an automation. The kernel asks which before the
 * handler runs, and the area of THAT is needed.
 */
export type EditorRoute = RoleRoute & { area: 'everyone' | readonly Area[]; people?: true; message?: true };

const WRITING: readonly Area[] = ['campaigns', 'automations'];
const WRITING_OR_PEOPLE: readonly Area[] = [...WRITING, 'subscribers'];
const WRITING_OR_FILES: readonly Area[] = [...WRITING, 'files'];
const RESULTS: readonly Area[] = [...WRITING, 'reports'];

const SHELL = 'the shell of every screen';
const SEE = 'an editor writes for these people and needs to see what was sent and to whom; reading only';
const DRAFT = 'prepares a draft; only the owner can send it';

export const EDITOR_READS: readonly EditorRoute[] = [
  { method: 'GET', url: '/api/auth/me', area: 'everyone', why: SHELL },
  { method: 'GET', url: '/api/businesses', area: 'everyone', why: 'their own memberships' },
  { method: 'GET', url: '/api/heartbeat', area: 'everyone', why: SHELL },
  { method: 'GET', url: '/api/notices', area: 'everyone', why: 'the bell; the server leaves out what only an owner can act on' },
  { method: 'GET', url: '/api/home', area: 'everyone', why: 'the home screen; the server leaves out what only an owner can act on' },
  { method: 'GET', url: '/api/activity', area: ['subscribers'], why: SEE },
  { method: 'GET', url: '/api/activity/messages/:id', area: ['subscribers'], why: SEE },
  { method: 'GET', url: '/api/subscribers', area: ['subscribers'], why: SEE },
  { method: 'GET', url: '/api/subscribers/:id', area: ['subscribers'], why: SEE },
  { method: 'GET', url: '/api/subscribers/history', area: ['subscribers'], why: SEE },
  { method: 'GET', url: '/api/subscribers/cleanup', area: ['subscribers'], why: 'numbers only' },
  { method: 'GET', url: '/api/subscriber-fields', area: WRITING_OR_PEOPLE, why: 'the owner\'s fields can be used in the words of a draft' },
  { method: 'GET', url: '/api/group-suggestions', area: ['subscribers'], why: 'numbers only; making a group of one is the owner\'s' },
  { method: 'GET', url: '/api/group-rules/options', area: ['subscribers'], why: 'the names a smart group\'s conditions are said with; names only, and not of the files that were imported' },
  { method: 'GET', url: '/api/groups', area: WRITING_OR_PEOPLE, why: 'choosing the audience of a draft' },
  { method: 'GET', url: '/api/groups/:id', area: WRITING_OR_PEOPLE, why: 'choosing the audience of a draft' },
  { method: 'GET', url: '/api/groups/:id/members', area: ['subscribers'], why: SEE },
  { method: 'GET', url: '/api/broadcasts', area: WRITING_OR_PEOPLE, why: DRAFT + '; a rule or a step that asks about a mailing chooses it here' },
  { method: 'GET', url: '/api/broadcasts/:id', area: RESULTS, why: DRAFT },
  { method: 'GET', url: '/api/broadcasts/:id/review', area: WRITING, message: true, why: 'the editor loads a draft from here' },
  { method: 'GET', url: '/api/broadcasts/:id/preview', area: RESULTS, why: DRAFT },
  { method: 'GET', url: '/api/campaigns', area: ['campaigns'], why: DRAFT },
  { method: 'GET', url: '/api/test-sends/:id', area: WRITING, why: 'whether a test they asked for went out; the handler shows an editor only their own' },
  { method: 'GET', url: '/api/pictures', area: WRITING_OR_FILES, why: 'choosing a picture for a draft' },
  { method: 'GET', url: '/api/pictures/:id', area: WRITING_OR_FILES, why: 'choosing a picture for a draft' },
  { method: 'GET', url: '/api/pictures/:id/image', area: WRITING_OR_FILES, why: 'choosing a picture for a draft' },
  { method: 'GET', url: '/api/brand', area: WRITING, why: 'a new draft starts with the look of the business' },
  { method: 'GET', url: '/api/design-gallery', area: WRITING, why: DRAFT },
  { method: 'GET', url: '/api/design-gallery/item', area: WRITING, why: DRAFT },
  { method: 'GET', url: '/api/design-gallery/preview', area: WRITING, why: DRAFT },
  { method: 'GET', url: '/api/design/preview', area: ['campaigns'], why: 'the template on their own screen; only whoever handed it over sees it' },
  { method: 'GET', url: '/api/templates', area: WRITING, why: DRAFT },
  { method: 'GET', url: '/api/templates/:id', area: WRITING, why: DRAFT },
  { method: 'GET', url: '/api/templates/:id/preview', area: WRITING, why: DRAFT },
  { method: 'GET', url: '/api/automations', area: ['automations'], why: DRAFT },
  { method: 'GET', url: '/api/automations/:id', area: ['automations'], why: DRAFT },
  { method: 'GET', url: '/api/automations/:id/trial', area: ['automations'], why: 'shows what would happen to one person; writes and sends nothing' },
  { method: 'GET', url: '/api/files', area: WRITING_OR_FILES, why: 'choosing a file for a draft' },
  { method: 'GET', url: '/api/files/:id', area: WRITING_OR_FILES, why: 'choosing a file for a draft' },
  { method: 'GET', url: '/api/files/:id/recipients', area: ['files'], people: true, why: SEE },
  { method: 'GET', url: '/api/file-log', area: ['files'], people: true, why: SEE },
  { method: 'GET', url: '/api/reports', area: ['reports'], why: 'results of what they wrote' },
  { method: 'GET', url: '/api/sending-capacity', area: RESULTS, why: 'numbers only, on the report they may read' },
  { method: 'GET', url: '/api/settings', area: WRITING, why: 'the footer and sender the draft is shown with' },
];

export const EDITOR_WRITES: readonly EditorRoute[] = [
  { method: 'POST', url: '/api/broadcasts', area: ['campaigns'], why: DRAFT },
  { method: 'PATCH', url: '/api/broadcasts/:id', area: WRITING, message: true, why: DRAFT + '; an edit drops the owner\'s review of it, and anything past a draft is refused' },
  { method: 'POST', url: '/api/broadcasts/:id/lint', area: WRITING, message: true, why: 'runs a check and stores its result; sends nothing' },
  { method: 'POST', url: '/api/broadcasts/:id/duplicate', area: ['campaigns'], message: true, why: DRAFT },
  { method: 'POST', url: '/api/broadcasts/:id/test-to-me', area: WRITING, message: true, why: 'a test of a draft to the address they sign in with; it takes no address, so it can reach nobody else' },
  { method: 'POST', url: '/api/broadcasts/:id/ready', area: ['campaigns'], message: true, why: 'asks the owner to look at a draft; permits nothing' },
  { method: 'PATCH', url: '/api/campaigns/:id', area: ['campaigns'], message: true, why: 'the private name and the folder; no reader sees either' },
  { method: 'POST', url: '/api/pictures', area: WRITING_OR_FILES, why: 'adds a picture for a draft; it reaches nobody until the owner sends it' },
  { method: 'PATCH', url: '/api/pictures/:id', area: WRITING_OR_FILES, why: 'the name and words kept in the library; messages keep the words they were written with' },
  { method: 'POST', url: '/api/design/preview', area: ['campaigns'], why: 'shows a template before it is saved; stores nothing' },
  { method: 'POST', url: '/api/design/from-text', area: WRITING, why: 'a pure conversion; stores nothing' },
  { method: 'POST', url: '/api/templates', area: ['campaigns'], why: 'prepares a template; sends nothing' },
  { method: 'PATCH', url: '/api/templates/:id', area: ['campaigns'], why: 'prepares a template; drafts already made from it do not change' },
  { method: 'POST', url: '/api/templates/:id/use', area: ['campaigns'], why: DRAFT },
  { method: 'POST', url: '/api/files', area: ['files'], why: 'stores a file that waits: no link and no request address exist until an owner approves it or sends a message with it' },
  { method: 'POST', url: '/api/automations', area: ['automations'], why: 'created switched off; only the owner switches it on, after a review' },
  { method: 'PATCH', url: '/api/automations/:id', area: ['automations'], why: 'refused while it is on; switching on needs a fresh review by the owner' },
  { method: 'POST', url: '/api/automations/:id/steps', area: ['automations'], why: 'refused while it is on; switching on needs a fresh review by the owner' },
  { method: 'PATCH', url: '/api/automations/:id/steps/:stepId', area: ['automations'], why: 'refused while it is on; switching on needs a fresh review by the owner' },
  { method: 'POST', url: '/api/automations/:id/duplicate', area: ['automations'], why: 'reads one automation, which they may, and makes a copy that is off; only the owner switches it on' },
  { method: 'POST', url: '/api/automations/:id/steps/:stepId/duplicate', area: ['automations'], why: 'refused while it is on; switching on needs a fresh review by the owner' },
  { method: 'DELETE', url: '/api/automations/:id/steps/:stepId', area: ['automations'], why: 'refused while it is on, and for a message anybody received' },
  { method: 'POST', url: '/api/account/language', area: 'everyone', why: 'their own screen language' },
  { method: 'POST', url: '/api/businesses/switch', area: 'everyone', why: 'moves their own session between their own businesses' },
  { method: 'POST', url: '/api/businesses/join', area: 'everyone', why: 'accepts an invitation sent to their own address' },
  { method: 'POST', url: '/api/notices/seen', area: 'everyone', why: 'marks their own bell as read' },
];

const OWN = 'their own login and businesses';
/** Every role that is not the owner's. Nothing about the business but its name. */
const OWN_ROUTES: readonly RoleRoute[] = [
  { method: 'GET', url: '/api/auth/me', why: OWN },
  { method: 'GET', url: '/api/businesses', why: OWN },
  { method: 'POST', url: '/api/businesses/switch', why: OWN },
  { method: 'POST', url: '/api/businesses/join', why: OWN },
  { method: 'POST', url: '/api/account/language', why: OWN },
];

export const VIEWER_ROUTES: readonly RoleRoute[] = [
  ...OWN_ROUTES,
  { method: 'GET', url: '/api/home', why: 'the figures; the alerts are only those about a report they may open' },
  { method: 'GET', url: '/api/notices', why: 'the bell, with the same alerts' },
  { method: 'POST', url: '/api/notices/seen', why: 'marks their own bell as read' },
  { method: 'GET', url: '/api/reports', why: 'numbers only; no reader is named' },
  { method: 'GET', url: '/api/broadcasts/:id', why: 'the report of one mailing, without the people in it; a draft is a 404, and one that already reached people keeps its numbers and not its words' },
  { method: 'GET', url: '/api/broadcasts/:id/preview', why: 'the mailing as it was sent, for a made-up reader; a draft is a 404' },
  { method: 'GET', url: '/api/sending-capacity', why: 'numbers only, on the report of a mailing that is going out' },
];

export const BOOKKEEPER_ROUTES: readonly RoleRoute[] = [
  ...OWN_ROUTES,
  { method: 'GET', url: '/api/billing', why: 'the plan, the next charge and the usage; ending the plan is the owner\'s' },
  { method: 'GET', url: '/api/sending-capacity', why: 'the daily limit on the plan screen; numbers only' },
];

const keyed = <R extends RoleRoute>(list: readonly R[]): ReadonlyMap<string, R> => new Map(list.map((r) => [`${r.method} ${r.url}`, r]));
const EDITOR = keyed([...EDITOR_READS, ...EDITOR_WRITES]);
const VIEWER = keyed(VIEWER_ROUTES);
const BOOKKEEPER = keyed(BOOKKEEPER_ROUTES);

const has = (who: Standing, a: Area): boolean => who.areas === null || who.areas.includes(a);

/** The one question of who may reach a route. */
export function mayReach(who: Standing, method: string, url: string): boolean {
  const key = `${method} ${url}`;
  switch (who.role) {
    case 'owner': return true;
    case 'member': {
      const line = EDITOR.get(key);
      return line !== undefined && (line.area === 'everyone' || line.area.some((a) => has(who, a))) && (line.people !== true || has(who, 'subscribers'));
    }
    case 'viewer': return VIEWER.has(key);
    case 'bookkeeper': return BOOKKEEPER.has(key);
    default: return false;
  }
}
/** May this person read a subscriber's address or name? */
export const seesPeople = (who: Standing): boolean => mayReach(who, 'GET', '/api/subscribers/:id');
/** The same question, for code that knows nothing of HTTP (`domain/dashboard/home.ts`). */
export const lookerOf = (who: Standing): { owner: boolean; may: (method: string, url: string) => boolean } =>
  ({ owner: who.role === 'owner', may: (method, url) => mayReach(who, method, url) });
/** Does this person work on this message? An automation's messages belong to the automations, every other one to the campaigns. */
export const worksOn = (who: Standing, automationId: string | null): boolean =>
  who.role === 'owner' || (who.role === 'member' && has(who, automationId === null ? 'campaigns' : 'automations'));
/** Must the kernel ask `worksOn` before this route? Only a limited editor can get a different answer from it. */
export const asksWhichMessage = (who: Standing, method: string, url: string): boolean =>
  who.role !== 'owner' && who.areas !== null && EDITOR.get(`${method} ${url}`)?.message === true;
/** An editor with no limit. */
export const editorMay = (method: string, url: string): boolean => mayReach({ role: 'member', areas: null }, method, url);
