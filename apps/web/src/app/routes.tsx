/**
 * apps/web/src/app/routes.tsx — the route table, as data.
 *
 * It is data so a test can walk EVERY route (test/ft2-routes.dom.test.tsx): "the manual-setup
 * button is on every screen" (founder, doc 24 P3-M1) is only true if a route added later cannot
 * dodge it. The import steps are a full-screen flow with their own shell; everything else is in
 * `Shell`. Both shells render `ManualSetupButton`.
 */
import { useEffect, type ReactElement } from 'react';
import { Navigate, Route, Routes, useNavigate, useSearchParams } from 'react-router-dom';
import { AppProviders } from './providers.tsx';
import { StartScreen } from '../pages/Start.tsx';
import { Loading } from '../components/primitives.tsx';
import { useAssistantOptional } from '../lib/assistant.tsx';
import { useAccess, type Access } from '../lib/access.ts';
import { Refused } from '../components/refused.tsx';
import { main as he } from '../i18n/index.ts';
import { Shell } from './Shell.tsx';
import { HomeScreen } from '../pages/Home.tsx';
import { SmartGroupsScreen } from '../pages/SmartGroups.tsx';
import { PeopleFieldsScreen } from '../pages/PeopleFields.tsx';
import { FormsScreen } from '../pages/Forms.tsx';
import { FormDetailScreen } from '../pages/FormDetail.tsx';
import { PeopleHistoryScreen } from '../pages/PeopleHistory.tsx';
import { PeopleCleanupScreen } from '../pages/PeopleCleanup.tsx';
import { SubscribersScreen } from '../pages/Subscribers.tsx';
import { SubscriberDetailScreen } from '../pages/SubscriberDetail.tsx';
import { BroadcastsScreen } from '../pages/Broadcasts.tsx';
import { BroadcastReportScreen } from '../pages/BroadcastReport.tsx';
import { ComposerScreen } from '../pages/Composer.tsx';
import { GroupsScreen } from '../pages/Groups.tsx';
import { GroupDetailScreen } from '../pages/GroupDetail.tsx';
import { TemplatesScreen } from '../pages/Templates.tsx';
import { TemplateEditorScreen } from '../pages/TemplateEditor.tsx';
import { FilesScreen } from '../pages/Files.tsx';
import { PicturesScreen } from '../pages/Pictures.tsx';
import { FileDetailScreen } from '../pages/FileDetail.tsx';
import { FileLogScreen } from '../pages/FileLog.tsx';
import { InboundScreen } from '../pages/Inbound.tsx';
import { SETTINGS_SECTIONS, SettingsScreen } from '../pages/Settings.tsx';
import { HelpScreen } from '../pages/Help.tsx';
import { ImportShell } from '../components/import.tsx';
import { ImportUploadScreen } from '../pages/ImportUpload.tsx';
import { ImportBatchScreen } from '../pages/ImportBatch.tsx';
import { TestEmailScreen } from '../pages/TestEmail.tsx';
import { AutomationsScreen } from '../pages/Automations.tsx';
import { AutomationDetailScreen } from '../pages/AutomationDetail.tsx';
import { IntegrationsScreen } from '../pages/Integrations.tsx';
import { WebhooksScreen } from '../pages/Webhooks.tsx';
import { ApiDocsScreen } from '../pages/ApiDocs.tsx';
import { ReportsScreen } from '../pages/Reports.tsx';
import { SignupKitScreen } from '../pages/SignupKit.tsx';

/** A screen this person has no use for: every request on it would be refused, so none is made and the screen says whose it is. */
const Screen = ({ needs, children }: { needs: keyof Access; children: ReactElement }) => (useAccess()[needs] ? children : <Refused />);
const OwnerScreen = ({ children }: { children: ReactElement }) => <Screen needs="owner">{children}</Screen>;
/** The editor of messages: a mailing, or a step reached from its automation. */
const WriteScreen = () => {
  const step = useSearchParams()[0].has('automation');
  return <Screen needs={step ? 'automations' : 'campaigns'}><ComposerScreen /></Screen>;
};

type Entry = { path: string; element: ReactElement };

/** The import steps are a full-screen flow with no sidebar (visual 23 §6). */
export const IMPORT_ROUTES: Entry[] = [
  { path: 'subscribers/import', element: <OwnerScreen><ImportUploadScreen /></OwnerScreen> },
  { path: 'subscribers/import/:importId', element: <OwnerScreen><ImportBatchScreen /></OwnerScreen> },
];

export const SHELL_ROUTES: Entry[] = [
  { path: 'subscribers', element: <Screen needs="people"><SubscribersScreen /></Screen> },
  { path: 'subscribers/smart', element: <Screen needs="people"><SmartGroupsScreen /></Screen> },
  { path: 'subscribers/fields', element: <Screen needs="people"><PeopleFieldsScreen /></Screen> },
  { path: 'subscribers/history', element: <Screen needs="people"><PeopleHistoryScreen /></Screen> },
  { path: 'subscribers/cleanup', element: <Screen needs="people"><PeopleCleanupScreen /></Screen> },
  { path: 'subscribers/forms', element: <OwnerScreen><FormsScreen /></OwnerScreen> },
  { path: 'subscribers/forms/:id', element: <OwnerScreen><FormDetailScreen /></OwnerScreen> },
  { path: 'subscribers/groups', element: <Screen needs="people"><GroupsScreen /></Screen> },
  { path: 'subscribers/groups/:id', element: <Screen needs="people"><GroupDetailScreen /></Screen> },
  { path: 'subscribers/:id', element: <Screen needs="people"><SubscriberDetailScreen /></Screen> },
  { path: 'broadcasts', element: <Screen needs="campaigns"><BroadcastsScreen /></Screen> },
  { path: 'broadcasts/new', element: <WriteScreen /> },
  { path: 'broadcasts/templates', element: <Screen needs="campaigns"><TemplatesScreen /></Screen> },
  { path: 'broadcasts/templates/new', element: <Screen needs="campaigns"><TemplateEditorScreen /></Screen> },
  { path: 'broadcasts/templates/:id', element: <Screen needs="campaigns"><TemplateEditorScreen /></Screen> },
  { path: 'broadcasts/:id', element: <Screen needs="results"><BroadcastReportScreen /></Screen> },
  { path: 'automations', element: <Screen needs="automations"><AutomationsScreen /></Screen> },
  { path: 'automations/:id', element: <Screen needs="automations"><AutomationDetailScreen /></Screen> },
  { path: 'reports', element: <Screen needs="reports"><ReportsScreen /></Screen> },
  { path: 'signup-kit', element: <Screen needs="people"><SignupKitScreen /></Screen> },
  { path: 'setup/test-email', element: <OwnerScreen><TestEmailScreen /></OwnerScreen> },
  { path: 'pictures', element: <Screen needs="pictures"><PicturesScreen /></Screen> },
  { path: 'files', element: <Screen needs="files"><FilesScreen /></Screen> },
  { path: 'files/:id', element: <Screen needs="files"><FileDetailScreen /></Screen> },
  { path: 'file-log', element: <Screen needs="fileLog"><FileLogScreen /></Screen> },
  { path: 'inbound', element: <OwnerScreen><InboundScreen /></OwnerScreen> },
  { path: 'integrations', element: <OwnerScreen><IntegrationsScreen /></OwnerScreen> },
  { path: 'integrations/webhooks', element: <OwnerScreen><WebhooksScreen /></OwnerScreen> },
  { path: 'integrations/api-docs', element: <OwnerScreen><ApiDocsScreen /></OwnerScreen> },
  { path: 'settings', element: <SettingsScreen /> },
  ...SETTINGS_SECTIONS.map((section) => ({ path: `settings/${section}`, element: <SettingsScreen section={section} /> })),
  { path: 'help', element: <HelpScreen /> },
];

/** Every path the signed-in app answers, `index` as '' (the walk test fills `:param`s itself). */
export const ALL_ROUTE_PATHS: string[] = ['', 'start', ...IMPORT_ROUTES.map((r) => r.path), ...SHELL_ROUTES.map((r) => r.path)];

/**
 * The landing rule (doc 21 §2.1): the FIRST login with the assistant available goes to `/start`; a
 * returning owner, an owner with the assistant off or unavailable, and any deep link stay where they
 * are. Decided once per page load by `AssistantProvider.landing`; nothing is shown until it knows.
 */
function HomeRoute() {
  const as = useAssistantOptional();
  const navigate = useNavigate();
  const may = useAccess();
  const landing = as?.landing ?? 'home';
  useEffect(() => {
    if (landing !== 'start' || !as) return;
    as.landed();
    navigate('/start', { replace: true });
  }, [landing, as, navigate]);
  if (landing === 'pending') return <Loading label={he.shell.loading} />;
  if (landing === 'start') return null;
  if (!may.home) return may.plan ? <Navigate to="/settings/plan" replace /> : <Refused />;
  return <HomeScreen />;
}

export function AppRoutes() {
  return (
    <Routes>
      <Route element={<AppProviders />}>
      <Route path="start" element={<StartScreen />} />
      <Route element={<ImportShell />}>
        {IMPORT_ROUTES.map((r) => <Route key={r.path} path={r.path} element={r.element} />)}
      </Route>
      <Route element={<Shell />}>
        <Route index element={<HomeRoute />} />
        {SHELL_ROUTES.map((r) => <Route key={r.path} path={r.path} element={r.element} />)}
        {/* An unknown path is the owner's typo, not an error page: send them home. */}
        <Route path="*" element={<Navigate to="/" replace />} />
      </Route>
      </Route>
    </Routes>
  );
}
