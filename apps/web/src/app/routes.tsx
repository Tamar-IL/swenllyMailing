/**
 * apps/web/src/app/routes.tsx — the route table, as data.
 *
 * It is data so a test can walk EVERY route (test/ft2-routes.dom.test.tsx): "the manual-setup
 * button is on every screen" (founder, doc 24 P3-M1) is only true if a route added later cannot
 * dodge it. The import steps are a full-screen flow with their own shell; everything else is in
 * `Shell`. Both shells render `ManualSetupButton`.
 */
import { useEffect, type ReactElement } from 'react';
import { Navigate, Route, Routes, useNavigate } from 'react-router-dom';
import { AppProviders } from './providers.tsx';
import { StartScreen } from '../pages/Start.tsx';
import { Loading } from '../components/primitives.tsx';
import { useAssistantOptional } from '../lib/assistant.tsx';
import { ScreenHeader } from '../components/status.tsx';
import { OwnerOnly } from '../lib/hooks.tsx';
import { account as ac } from '../i18n/index.ts';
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

/** A screen an editor has no use for: every request on it would be refused. */
const OwnerScreen = ({ children }: { children: ReactElement }) =>
  <OwnerOnly instead={<><ScreenHeader title={ac.ownerOnly.title} /><p>{ac.ownerOnly.body}</p></>}>{children}</OwnerOnly>;

type Entry = { path: string; element: ReactElement };

/** The import steps are a full-screen flow with no sidebar (visual 23 §6). */
export const IMPORT_ROUTES: Entry[] = [
  { path: 'subscribers/import', element: <OwnerScreen><ImportUploadScreen /></OwnerScreen> },
  { path: 'subscribers/import/:importId', element: <OwnerScreen><ImportBatchScreen /></OwnerScreen> },
];

export const SHELL_ROUTES: Entry[] = [
  { path: 'subscribers', element: <SubscribersScreen /> },
  { path: 'subscribers/smart', element: <SmartGroupsScreen /> },
  { path: 'subscribers/fields', element: <PeopleFieldsScreen /> },
  { path: 'subscribers/history', element: <PeopleHistoryScreen /> },
  { path: 'subscribers/cleanup', element: <PeopleCleanupScreen /> },
  { path: 'subscribers/forms', element: <OwnerScreen><FormsScreen /></OwnerScreen> },
  { path: 'subscribers/forms/:id', element: <OwnerScreen><FormDetailScreen /></OwnerScreen> },
  { path: 'subscribers/groups', element: <GroupsScreen /> },
  { path: 'subscribers/groups/:id', element: <GroupDetailScreen /> },
  { path: 'subscribers/:id', element: <SubscriberDetailScreen /> },
  { path: 'broadcasts', element: <BroadcastsScreen /> },
  { path: 'broadcasts/new', element: <ComposerScreen /> },
  { path: 'broadcasts/templates', element: <TemplatesScreen /> },
  { path: 'broadcasts/templates/new', element: <TemplateEditorScreen /> },
  { path: 'broadcasts/templates/:id', element: <TemplateEditorScreen /> },
  { path: 'broadcasts/:id', element: <BroadcastReportScreen /> },
  { path: 'automations', element: <AutomationsScreen /> },
  { path: 'automations/:id', element: <AutomationDetailScreen /> },
  { path: 'reports', element: <ReportsScreen /> },
  { path: 'signup-kit', element: <SignupKitScreen /> },
  { path: 'setup/test-email', element: <OwnerScreen><TestEmailScreen /></OwnerScreen> },
  { path: 'pictures', element: <PicturesScreen /> },
  { path: 'files', element: <FilesScreen /> },
  { path: 'files/:id', element: <FileDetailScreen /> },
  { path: 'file-log', element: <FileLogScreen /> },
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
  const landing = as?.landing ?? 'home';
  useEffect(() => {
    if (landing !== 'start' || !as) return;
    as.landed();
    navigate('/start', { replace: true });
  }, [landing, as, navigate]);
  if (landing === 'pending') return <Loading label={he.shell.loading} />;
  if (landing === 'start') return null;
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
