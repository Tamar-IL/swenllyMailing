/**
 * apps/web/src/app/Shell.tsx — the persistent chrome: nav, global header, offline bar, toast.
 *
 * UX §1.1. Two things here are IA decisions rather than chrome, and both are stated in the flows
 * doc as such:
 *
 *  1. **The tenant's subscribe address is in the global header, on every screen.** "The owner's
 *     inbound address IS their signup form, and it must never be more than zero clicks away."
 *     With a copy button, because §6.4 r5 forbids making a non-technical RTL user select an LTR
 *     substring with a mouse.
 *  2. **The heartbeat sits beside it** (L7). Silence read as failure is the thing it defends
 *     against, so it is present even on screens that have nothing to do with inbound mail.
 *
 * The sidebar is at `inset-inline-start`, which IS the right edge in RTL — the flows doc's
 * "right-hand sidebar", achieved without ever writing `right:` (visual §3.3). Under 768px it
 * becomes a bottom tab bar. No physical properties anywhere; `test/no-physical-css.test.ts`
 * fails the build on one.
 */
import { useMemo, type ReactElement } from 'react';
import { NavLink, Outlet, useLocation } from 'react-router-dom';
import { Machine } from '../lib/bidi.tsx';
import { CopyButton, OfflineBar, Toast } from '../components/primitives.tsx';
import { NavBadge } from '../components/data.tsx';
import { Heartbeat } from '../components/status.tsx';
import {
  IconChart, IconFile, IconHome, IconRepeat, IconInbox, IconPicture, IconMegaphone, IconSettings, IconUsers, IconPlug,
} from '../components/icons.tsx';
import { ManualSetupButton, SetupStrip } from '../components/setup.tsx';
import { AssistantSlot } from '../components/assistantSlot.tsx';
import { AssistantSkipLink } from '../components/assistant.tsx';
import { AccountMenu } from '../components/shell/AccountMenu.tsx';
import { Bell } from '../components/shell/Bell.tsx';
import { BusinessMenu } from '../components/shell/BusinessMenu.tsx';
import { UsageBar } from '../components/shell/UsageBar.tsx';
import { AppProviders } from './providers.tsx';
import { main as he } from '../i18n/index.ts';
import { account as ac } from '../i18n/index.ts';
import { growth as hg } from '../i18n/index.ts';
import { pictures as hp } from '../i18n/index.ts';
import { integrations as hin } from '../i18n/index.ts';
import { useAccess, type Access } from '../lib/access.ts';
import { useMe, useNow, useOnline, useQuery } from '../lib/hooks.tsx';
import type { BillingView, Heartbeat as HeartbeatData, InboundData } from '../lib/api.ts';

type NavItem = {
  to: string; label: string; short?: string; icon: (p: { size?: number }) => ReactElement; end: boolean; needs: keyof Access;
  /** On a phone it has no tab of its own while `under` has one: that screen leads to it, and its tab stays lit there. */
  under?: string; badge?: true;
};
const NAV: readonly NavItem[] = [
  { to: '/', label: he.nav.home, icon: IconHome, end: true, needs: 'home' },
  { to: '/subscribers', label: he.nav.subscribers, icon: IconUsers, end: false, needs: 'people' },
  // A phone's bottom bar holds six. What sits `under` another screen is in that screen's second-level links there.
  { to: '/broadcasts', label: he.nav.broadcasts, icon: IconMegaphone, end: false, needs: 'campaigns' },
  { to: '/automations', label: hg.nav.automations, icon: IconRepeat, end: false, needs: 'automations', under: '/broadcasts' },
  { to: '/reports', label: hg.nav.reports, icon: IconChart, end: false, needs: 'reports', under: '/broadcasts' },
  { to: '/files', label: he.nav.files, icon: IconFile, end: false, needs: 'files' },
  { to: '/pictures', label: hp.nav.pictures, icon: IconPicture, end: false, needs: 'pictures', under: '/files' },
  { to: '/inbound', label: he.nav.inbound, short: he.nav.inboundShort, icon: IconInbox, end: false, badge: true, needs: 'owner' },
  // On a phone Settings leads here.
  { to: '/integrations', label: hin.nav.title, icon: IconPlug, end: false, needs: 'owner', under: '/settings' },
  { to: '/settings', label: he.nav.settings, icon: IconSettings, end: false, needs: 'owner' },
];
/** The bookkeeper's one screen, by its own name. */
const PLAN_ITEM: NavItem = { to: '/settings/plan', label: ac.nav.plan, icon: IconSettings, end: false, needs: 'plan' };

/** The full name, and on a phone's bottom bar a shorter one where the full one would take two lines. */
const NavLabel = ({ label, short }: { label: string; short: string | undefined }) => (short === undefined || short === label
  ? <span className="app-nav__label">{label}</span>
  : <><span className="app-nav__label app-nav__label--full">{label}</span><span className="app-nav__label app-nav__label--short">{short}</span></>);

export function Shell() {
  const me = useMe();
  const may = useAccess();
  const items = (may.plan && !may.owner ? [PLAN_ITEM] : NAV).filter((i) => may[i.needs]);
  const tabs = new Set(items.map((i) => i.to));
  const online = useOnline();
  const now = useNow();
  const location = useLocation();

  // L7: polled, because its whole claim is "right now". Everything else in this app is fetched
  // once per navigation (see the note on `useQuery`).
  const heartbeat = useQuery<HeartbeatData>(may.address ? '/api/heartbeat' : null, { pollMs: 30_000 });
  // The nav badge needs the approval count on every screen, so it rides along with the inbound
  // read rather than getting an endpoint of its own.
  const inbound = useQuery<InboundData>(may.owner ? '/api/inbound' : null);
  const pending = inbound.data?.approvals.length ?? 0;
  const billing = useQuery<BillingView>(may.plan ? '/api/billing' : null);
  // A section of the settings is a part of one screen: the side menu stays, and only the part changes.
  const screen = useMemo(() => (location.pathname.startsWith('/settings') ? '/settings' : location.pathname), [location.pathname]);

  return (
    <AppProviders>
    <div className="shell">
      <a className="skip-link" href="#main">{he.shell.skipToContent}</a>
      <AssistantSkipLink />

      {/* One row at every width. On a phone the address and the system's state are in the account menu; the business, the setup
          button (founder: every screen, never in a menu) and the bell stay. */}
      <header className="app-header">
        <div className="app-header__brand">{he.shell.brand}</div>
        <BusinessMenu />
        {may.address ? <div className="app-header__address">
          <span className="app-header__address-label">{he.shell.yourAddress}</span>
          <span className="with-copy">
            <Machine value={me.addresses.subscribe} />
            <CopyButton value={me.addresses.subscribe} label={he.shell.copy} toastMessage={he.shell.copied} />
          </span>
          <Heartbeat data={heartbeat.data} now={now} />
        </div> : null}
        <div className="app-header__account">
          <ManualSetupButton />
          {may.home ? <Bell now={now} /> : null}
          <AccountMenu heartbeat={heartbeat.data} unreachable={heartbeat.error !== null} now={now} billing={billing.data} />
        </div>
      </header>

      {!online ? <OfflineBar message={he.shell.offline} /> : null}

      <SetupStrip />

      <div className="shell__body">
        <nav className="app-sidebar" aria-label={he.nav.home}>
          <ul className="app-nav">
            {items.map((item) => (
              <li key={item.to} className={item.under && tabs.has(item.under) ? 'app-nav__wide' : undefined}>
                <NavLink
                  to={item.to}
                  end={item.end}
                  className={({ isActive }) => `app-nav__item${isActive ? ' is-active' : ''}${items.some((x) => x.under === item.to && location.pathname.startsWith(x.to)) ? ' is-active-phone' : ''}`}
                >
                  <item.icon size={20} />
                  <NavLabel label={item.label} short={item.short} />
                  {item.badge ? <NavBadge count={pending} /> : null}
                </NavLink>
              </li>
            ))}
          </ul>
          {billing.data ? <div className="app-sidebar__usage"><UsageBar billing={billing.data} /></div> : null}
        </nav>

        {/* `key` on the location so a screen remounts on navigation: no stale state carried
            between two subscriber details, which is where "wrong person's data" bugs live. */}
        <main className="app-main" id="main" key={screen}>
          <Outlet />
        </main>
      </div>

      {/* The floating assistant (doc 21 §4.1): renders nothing unless it is usable for this owner. */}
      <AssistantSlot />
      <Toast />
    </div>
    </AppProviders>
  );
}
