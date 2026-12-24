/**
 * apps/web/src/components/subnav.tsx — the second-level toggles `נרשמים · קבוצות` and
 * `דיוורים · תבניות` (doc 21 §1, visual 23 §7.1). Two links, not a segmented control and not pills.
 */
import { NavLink } from 'react-router-dom';
import * as he from '../i18n/he.ts';
import * as hp from '../i18n/hePictures.ts';
import * as hg from '../i18n/heGrowth.ts';

export type SubnavItem = { to: string; label: string; end?: boolean };

export function Subnav({ items }: { items: SubnavItem[] }) {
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

export const SubscribersSubnav = () => (
  <Subnav items={[
    { to: '/subscribers', label: he.subnav.subscribers },
    { to: '/subscribers/groups', label: he.subnav.groups, end: false },
  ]} />
);

export const FilesSubnav = () => (
  <Subnav items={[{ to: '/files', label: hp.nav.files }, { to: '/pictures', label: hp.nav.pictures }]} />
);

export const BroadcastsSubnav = () => (
  <Subnav items={[
    { to: '/broadcasts', label: he.subnav.broadcasts },
    { to: '/automations', label: hg.nav.automations, end: false },
    { to: '/broadcasts/templates', label: he.subnav.templates, end: false },
    { to: '/reports', label: hg.nav.reports },
  ]} />
);
