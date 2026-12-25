/** A screen that is not open to this person, in words: what they are here, and who can change it. */
import type { ReactNode } from 'react';
import { Link, type LinkProps } from 'react-router-dom';
import { ScreenHeader } from './status.tsx';
import { account as ac } from '../i18n/index.ts';
import { opens, useAccess } from '../lib/access.ts';
import { useAuth } from '../lib/hooks.tsx';
import type { Me } from '../lib/api.ts';

/** The name of a role; empty for one that this page is too old to know. */
export const roleName = (role: Me['user']['role']): string => ac.role[role] ?? '';
/** What a role may do, in one sentence. A limited editor hears which areas are open. */
export const roleSentence = (role: Me['user']['role'], areas: readonly (keyof typeof ac.areas)[] | null | undefined): string =>
  (role === 'member' && areas ? ac.areasOnly(areas.map((a) => ac.areas[a] ?? a)) : ac.roleExplained[role] ?? '');

/**
 * A link that is there only for whoever the screen behind it is open to. The others get `instead`: nothing, or the same words
 * without the link when the sentence needs them. For any link to a screen that not everybody who sees the link has.
 */
export function ScreenLink({ instead = null, ...link }: LinkProps & { to: string; instead?: ReactNode }) {
  return opens(link.to, useAccess()) ? <Link {...link} /> : <>{instead}</>;
}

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
