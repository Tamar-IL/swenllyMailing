/**
 * apps/web/src/components/subnav.tsx — the second-level toggles `נרשמים · קבוצות` and
 * `דיוורים · תבניות` (doc 21 §1, visual 23 §7.1). Two links, not a segmented control and not pills.
 */
import { NavLink } from 'react-router-dom';
import { main as he } from '../i18n/index.ts';
import { pictures as hpic } from '../i18n/index.ts';
import { growth as hg } from '../i18n/index.ts';
import { people as hp } from '../i18n/index.ts';
import { forms as hf } from '../i18n/index.ts';
import { useAccess } from '../lib/access.ts';
import { useIsOwner } from '../lib/hooks.tsx';

export type SubnavItem = { to: string; label: string; end?: boolean };

export function Subnav({ items }: { items: SubnavItem[] }) {
  if (items.length < 2) return null;   // one screen has nowhere to go to
  return (
    <nav className="subnav" aria-label={he.subnav.label}>
      {items.map((item) => (
        <NavLink
          key={item.to} to={item.to} end={item.end ?? true}
          className="subnav__link"
        >
          {item.label}
        </NavLink>
      ))}
    </nav>
  );
}

export const SubscribersSubnav = () => {
  const owner = useIsOwner();
  return <Subnav items={[
    { to: '/subscribers', label: hp.nav.all },
    { to: '/subscribers/smart', label: hp.nav.smart },
    { to: '/subscribers/groups', label: hp.nav.groups, end: false },
    ...(owner ? [{ to: '/subscribers/forms', label: hf.nav.forms, end: false }] : []),
    { to: '/subscribers/fields', label: hp.nav.fields },
    { to: '/subscribers/history', label: hp.nav.history },
    { to: '/subscribers/cleanup', label: hp.nav.cleanup },
  ]} />;
};

export const FilesSubnav = () => {
  const may = useAccess();
  return <Subnav items={[...(may.files ? [{ to: '/files', label: hpic.nav.files }] : []), { to: '/pictures', label: hpic.nav.pictures }]} />;
};

export const BroadcastsSubnav = () => {
  const may = useAccess();
  return <Subnav items={[
    ...(may.campaigns ? [{ to: '/broadcasts', label: he.subnav.broadcasts }] : []),
    ...(may.automations ? [{ to: '/automations', label: hg.nav.automations, end: false }] : []),
    ...(may.campaigns ? [{ to: '/broadcasts/templates', label: he.subnav.templates, end: false }] : []),
    ...(may.reports ? [{ to: '/reports', label: hg.nav.reports }] : []),
  ]} />;
};
