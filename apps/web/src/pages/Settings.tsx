/**
 * apps/web/src/pages/Settings.tsx — the settings: a side menu, and one part at a time, each with its own address.
 *
 * `/settings` is the list of parts on a phone, and on a wide screen the list beside the first part. Two addresses from before the
 * split still work: `?drive=…` (the return from Google, a fixed redirect of the server) and `#brand`.
 */
import type { ReactNode } from 'react';
import { Link, Navigate, NavLink, useLocation } from 'react-router-dom';
import { ErrorState, Loading } from '../components/primitives.tsx';
import { ScreenHeader } from '../components/status.tsx';
import { IconChevron } from '../components/icons.tsx';
import { BrandSection } from '../components/pictures/BrandSection.tsx';
import { PreferencesSection } from '../components/preferences/PreferencesSection.tsx';
import { LanguageSwitch } from '../components/LanguageSwitch.tsx';
import { account as ac } from '../i18n/index.ts';
import { main as he } from '../i18n/index.ts';
import type { SettingsView } from '../lib/api.ts';
import { Refused } from '../components/refused.tsx';
import { useAccess } from '../lib/access.ts';
import { useMe, useQuery } from '../lib/hooks.tsx';
import { BusinessSection } from './settings/Business.tsx';
import { ConnectionsSection } from './settings/Connections.tsx';
import { NotificationsSection } from './settings/Notifications.tsx';
import { PlanSection } from './settings/Plan.tsx';
import { RemovalSection } from './settings/Removal.tsx';
import { SendingSection } from './settings/Sending.tsx';
import { SignupSection } from './settings/Signup.tsx';
import { TeamSection } from './settings/Team.tsx';
import type { SectionProps } from './settings/useSettingsForm.tsx';

export const SETTINGS_SECTIONS = ['business', 'sending', 'brand', 'signup', 'removal', 'preferences', 'notifications', 'team', 'plan', 'connections'] as const;
export type SettingsSection = (typeof SETTINGS_SECTIONS)[number];

/** The parts that edit the settings themselves; the others load what they need. */
const FORMS: Partial<Record<SettingsSection, (p: SectionProps & { reload: () => void }) => ReactNode>> = {
  business: BusinessSection, sending: SendingSection, signup: SignupSection, removal: RemovalSection, notifications: NotificationsSection,
};

function FormSection({ section }: { section: SettingsSection }) {
  const view = useQuery<SettingsView>('/api/settings');
  if (view.loading && !view.data) return <Loading label={he.shell.loading} />;
  if (!view.data) return <ErrorState title={he.errors.loadFailed} onRetry={view.refetch} retryLabel={he.errors.retry} />;
  const Form = FORMS[section]!;
  return <Form view={view.data} onSaved={view.refetch} reload={view.refetch} />;
}

export function SettingsScreen({ section = null }: { section?: SettingsSection | null }) {
  const me = useMe();
  const may = useAccess();
  const { search, hash } = useLocation();
  // The plan is also the bookkeeper's, without the menu of parts that are not.
  if (!may.owner) return may.plan && section === null ? <Navigate to="/settings/plan" replace /> : may.plan && section === 'plan' ? <><ScreenHeader title={ac.nav.plan} /><PlanSection /></> : <Refused />;
  if (section === null && new URLSearchParams(search).has('drive')) return <Navigate to={`/settings/connections${search}`} replace />;
  if (section === null && hash === '#brand') return <Navigate to="/settings/brand" replace />;
  const shown = section ?? 'business';
  return (
    <div className={`settings${section === null ? ' settings--list' : ''}`}>
      <nav className="settings__nav" aria-label={ac.nav.label}>
        <p className="settings__nav-title">{ac.nav.title}</p>
        <ul>
          {SETTINGS_SECTIONS.map((s) => (
            <li key={s}>
              <NavLink to={`/settings/${s}`} className={`settings__link${s === shown ? ' is-active' : ''}`} aria-current={s === shown ? 'page' : undefined}>
                <span className="settings__link-name">{ac.nav[s]}</span><span className="settings__link-about">{ac.nav.about[s]}</span>
                <IconChevron size={16} />
              </NavLink>
            </li>
          ))}
        </ul>
        <LanguageSwitch signedIn className="lang-switch lang-switch--settings" />
      </nav>
      <div className="settings__part">
        <Link to="/settings" className="settings__back"><IconChevron size={16} className="icon-back" />{ac.nav.back}</Link>
        <ScreenHeader title={ac.nav[shown]} />
        {FORMS[shown] ? <FormSection key={shown} section={shown} />
          : shown === 'brand' ? <BrandSection businessName={me.tenant.displayName} />
            : shown === 'preferences' ? <PreferencesSection />
            : shown === 'team' ? <TeamSection /> : shown === 'plan' ? <PlanSection /> : <ConnectionsSection />}
      </div>
    </div>
  );
}
