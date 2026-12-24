/** A screen that is not open to this person, in words: what they are here, and who can change it. */
import { ScreenHeader } from './status.tsx';
import { account as ac } from '../i18n/index.ts';
import { useAuth } from '../lib/hooks.tsx';
import type { Me } from '../lib/api.ts';

/** The name of a role; empty for one that this page is too old to know. */
export const roleName = (role: Me['user']['role']): string => ac.role[role] ?? '';
/** What a role may do, in one sentence. A limited editor hears which areas are open. */
export const roleSentence = (role: Me['user']['role'], areas: readonly (keyof typeof ac.areas)[] | null | undefined): string =>
  (role === 'member' && areas ? ac.areasOnly(areas.map((a) => ac.areas[a] ?? a)) : ac.roleExplained[role] ?? '');

export function Refused() {
  const { state } = useAuth();
  const user = state.status === 'signedIn' ? state.me.user : null;
  const wholeEditor = user?.role === 'member' && !user.areas;
  return (
    <>
      <ScreenHeader title={wholeEditor ? ac.ownerOnly.title : ac.refused.title} />
      {wholeEditor ? <p>{ac.ownerOnly.body}</p> : <>
        {user && roleName(user.role) ? <p>{ac.refused.youAre(roleName(user.role))} {roleSentence(user.role, user.areas)}</p> : null}
        <p>{ac.refused.ask}</p>
      </>}
    </>
  );
}
