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
import { AppProviders } from './providers.tsx';
import * as he from '../i18n/he.ts';
import * as hg from '../i18n/heGrowth.ts';
import * as hp from '../i18n/hePictures.ts';
import * as hin from '../i18n/heIntegrations.ts';
import { useAuth, useMe, useNow, useOnline, useQuery, useTheme } from '../lib/hooks.tsx';
import type { Heartbeat as HeartbeatData, InboundData } from '../lib/api.ts';

const NAV = [
  { to: '/', label: he.nav.home, icon: IconHome, end: true },
  { to: '/subscribers', label: he.nav.subscribers, icon: IconUsers, end: false },
  // `phone: false`: not in the phone's bottom bar (six is its limit). There they sit in the second-level
  // toggle of `דיוורים`, whose tab stays lit on them (`alsoOnPhone`).
  { to: '/broadcasts', label: he.nav.broadcasts, icon: IconMegaphone, end: false, alsoOnPhone: ['/automations', '/reports'] },
  { to: '/automations', label: hg.nav.automations, icon: IconRepeat, end: false, phone: false },
  { to: '/reports', label: hg.nav.reports, icon: IconChart, end: false, phone: false },
  { to: '/files', label: he.nav.files, icon: IconFile, end: false, alsoOnPhone: ['/pictures'] },
  { to: '/pictures', label: hp.nav.pictures, icon: IconPicture, end: false, phone: false },
  { to: '/inbound', label: he.nav.inbound, icon: IconInbox, end: false, badge: true },
  // On a phone Settings leads here.
  { to: '/integrations', label: hin.nav.title, icon: IconPlug, end: false, phone: false },
  { to: '/settings', label: he.nav.settings, icon: IconSettings, end: false, alsoOnPhone: ['/integrations'] },
] as const;

export function Shell() {
  const me = useMe();
  const { signOut } = useAuth();
  const online = useOnline();
  const now = useNow();
  const location = useLocation();
  const [theme, setTheme] = useTheme();

  // L7: polled, because its whole claim is "right now". Everything else in this app is fetched
  // once per navigation (see the note on `useQuery`).
  const heartbeat = useQuery<HeartbeatData>('/api/heartbeat', { pollMs: 30_000 });
  // The nav badge needs the approval count on every screen, so it rides along with the inbound
  // read rather than getting an endpoint of its own.
  const inbound = useQuery<InboundData>('/api/inbound');
  const pending = inbound.data?.approvals.length ?? 0;

  return (
    <AppProviders>
    <div className="shell">
      <a className="skip-link" href="#main">{he.shell.skipToContent}</a>
      <AssistantSkipLink />

      <header className="app-header">
        <div className="app-header__brand">{he.shell.brand}</div>

        <div className="app-header__address">
          <span className="app-header__address-label">{he.shell.yourAddress}</span>
          <span className="with-copy">
            <Machine value={me.addresses.subscribe} />
            <CopyButton
              value={me.addresses.subscribe}
              label={he.shell.copy}
              toastMessage={he.shell.copied}
            />
          </span>
          <Heartbeat data={heartbeat.data} now={now} />
        </div>

        <div className="app-header__account">
          {/* The founder's requirement: always visible, text label, never in a menu (doc 21 §2.2). */}
          <ManualSetupButton />
          <label className="theme-select">
            <span className="visually-hidden">{he.shell.themeSystem}</span>
            <select
              value={theme}
              onChange={(e) => setTheme(e.currentTarget.value as 'system' | 'light' | 'dark')}
            >
              <option value="system">{he.shell.themeSystem}</option>
              <option value="light">{he.shell.themeLight}</option>
              <option value="dark">{he.shell.themeDark}</option>
            </select>
          </label>
          <button type="button" className="btn btn--quiet btn--sm" onClick={() => void signOut()}>
            {he.shell.signOut}
          </button>
        </div>
      </header>

      {!online ? <OfflineBar message={he.shell.offline} /> : null}

      <SetupStrip />

      <div className="shell__body">
        <nav className="app-sidebar" aria-label={he.nav.home}>
          <ul className="app-nav">
            {NAV.map((item) => (
              <li key={item.to} className={'phone' in item ? 'app-nav__wide' : undefined}>
                <NavLink
                  to={item.to}
                  end={item.end}
                  className={({ isActive }) => `app-nav__item${isActive ? ' is-active' : ''}${'alsoOnPhone' in item && item.alsoOnPhone.some((p) => location.pathname.startsWith(p)) ? ' is-active-phone' : ''}`}
                >
                  <item.icon size={20} />
                  <span className="app-nav__label">{item.label}</span>
                  {'badge' in item && item.badge ? <NavBadge count={pending} /> : null}
                </NavLink>
              </li>
            ))}
          </ul>
        </nav>

        {/* `key` on the location so a screen remounts on navigation: no stale state carried
            between two subscriber details, which is where "wrong person's data" bugs live. */}
        <main className="app-main" id="main" key={location.pathname}>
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
