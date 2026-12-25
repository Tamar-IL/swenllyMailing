/**
 * apps/web/src/lib/access.ts — what the signed-in person can use, so that the menu, the screens and the links show that and nothing
 * else. The server decides (`apps/api/src/http/editorAccess.ts`); `test/account.dom.test.tsx` opens every screen as every role and
 * compares what it asks for with the server's list. A role or an area this page does not know shows nothing.
 */
import { useContext } from 'react';
import { AuthContext } from './hooks.tsx';
import type { Area, Me } from './api.ts';

export const AREAS: readonly Area[] = ['campaigns', 'automations', 'subscribers', 'files', 'reports'];

export type Access = {
  owner: boolean;
  /** The figures, the bell. */ home: boolean;
  /** The address people join at, and whether mail reaches us. */ address: boolean;
  people: boolean; campaigns: boolean; automations: boolean; files: boolean; pictures: boolean;
  /** Who asked for which file. */ fileLog: boolean;
  reports: boolean;
  /** The report of one mailing. */ results: boolean;
  plan: boolean;
};

export function accessOf(user: Pick<Me['user'], 'role' | 'areas'>): Access {
  const owner = user.role === 'owner', viewer = user.role === 'viewer', editor = user.role === 'member';
  const areas = user.areas ?? null;
  const has = (a: Area): boolean => owner || (editor && (areas === null || areas.includes(a)));
  const campaigns = has('campaigns'), automations = has('automations'), files = has('files'), people = has('subscribers'), reports = has('reports') || viewer;
  return {
    owner, home: owner || editor || viewer, address: owner || editor, people, campaigns, automations, files,
    pictures: campaigns || automations || files, fileLog: files && people, reports, results: campaigns || automations || reports,
    plan: owner || user.role === 'bookkeeper',
  };
}

const EVERYTHING = accessOf({ role: 'owner', areas: null });
/** Outside a signed-in page (a component on its own) nothing is hidden, as with `useIsOwner`. */
export function useAccess(): Access {
  const state = useContext(AuthContext)?.state;
  return state?.status === 'signedIn' ? accessOf(state.me.user) : EVERYTHING;
}

/** Which of those opens each address, the first that matches. A test opens every address of the app as every role and compares. */
const SCREENS: readonly (readonly [RegExp, keyof Access | null])[] = [
  [/^\/(help)?$/, null], [/^\/settings\/plan$/, 'plan'],
  [/^\/(settings|integrations|inbound|setup|start|subscribers\/(import|forms))(\/|$)/, 'owner'],
  [/^\/(subscribers|signup-kit)(\/|$)/, 'people'], [/^\/broadcasts(\/templates.*)?$/, 'campaigns'], [/^\/broadcasts\//, 'results'],
  [/^\/automations(\/|$)/, 'automations'], [/^\/reports$/, 'reports'], [/^\/pictures$/, 'pictures'], [/^\/files(\/|$)/, 'files'], [/^\/file-log$/, 'fileLog'],
];
/** Whether an address of the app opens a screen for this person, and not only the words that it is not theirs. */
export function opens(to: string, may: Access): boolean {
  const path = to.replace(/[?#].*$/, '');
  // The editor of messages: a mailing, or a step reached from its automation.
  if (path === '/broadcasts/new') return may[/[?&]automation=/.test(to) ? 'automations' : 'campaigns'];
  const found = SCREENS.find(([re]) => re.test(path));
  return found !== undefined && (found[1] === null || may[found[1]]);
}
