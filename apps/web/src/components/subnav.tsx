/**
 * apps/web/src/components/subnav.tsx — the second-level toggles `נרשמים · קבוצות` and
 * `דיוורים · תבניות` (doc 21 §1, visual 23 §7.1). Two links, not a segmented control and not pills.
 */
import { NavLink } from 'react-router-dom';
import * as he from '../i18n/he.ts';
import * as hpic from '../i18n/hePictures.ts';
import * as hg from '../i18n/heGrowth.ts';
import * as hp from '../i18n/hePeople.ts';
import { useIsOwner } from '../lib/hooks.tsx';
import * as hf from '../i18n/heForms.ts';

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

export const SubscribersSubnav = () => {
  const owner = useIsOwner();
  return (
    <Subnav items={[
      { to: '/subscribers', label: hp.nav.all },
      { to: '/subscribers/smart', label: hp.nav.smart },
      { to: '/subscribers/groups', label: hp.nav.groups, end: false },
      ...(owner ? [{ to: '/subscribers/forms', label: hf.nav.forms, end: false }] : []),   // an editor cannot open them
      { to: '/subscribers/fields', label: hp.nav.fields },
      { to: '/subscribers/history', label: hp.nav.history },
      { to: '/subscribers/cleanup', label: hp.nav.cleanup },
    ]} />
  );
};

export const FilesSubnav = () => (
  <Subnav items={[{ to: '/files', label: hpic.nav.files }, { to: '/pictures', label: hpic.nav.pictures }]} />
);

export const BroadcastsSubnav = () => (
  <Subnav items={[
    { to: '/broadcasts', label: he.subnav.broadcasts },
    { to: '/automations', label: hg.nav.automations, end: false },
    { to: '/broadcasts/templates', label: he.subnav.templates, end: false },
    { to: '/reports', label: hg.nav.reports },
  ]} />
);
