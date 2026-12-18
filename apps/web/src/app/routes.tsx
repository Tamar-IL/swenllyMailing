/**
 * apps/web/src/app/routes.tsx — the route table, as data.
 *
 * It is data so a test can walk EVERY route (test/ft2-routes.dom.test.tsx): "the manual-setup
 * button is on every screen" (founder, doc 24 P3-M1) is only true if a route added later cannot
 * dodge it. The import steps are a full-screen flow with their own shell; everything else is in
 * `Shell`. Both shells render `ManualSetupButton`.
 */
import type { ReactElement } from 'react';
import { Navigate, Route, Routes } from 'react-router-dom';
import { Shell } from './Shell.tsx';
import { HomeScreen } from '../pages/Home.tsx';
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
import { FileDetailScreen } from '../pages/FileDetail.tsx';
import { FileLogScreen } from '../pages/FileLog.tsx';
import { InboundScreen } from '../pages/Inbound.tsx';
import { SettingsScreen } from '../pages/Settings.tsx';
import { ImportShell } from '../components/import.tsx';
import { ImportUploadScreen } from '../pages/ImportUpload.tsx';
import { ImportBatchScreen } from '../pages/ImportBatch.tsx';
import { TestEmailScreen } from '../pages/TestEmail.tsx';

type Entry = { path: string; element: ReactElement };

/** The import steps are a full-screen flow with no sidebar (visual 23 §6). */
export const IMPORT_ROUTES: Entry[] = [
  { path: 'subscribers/import', element: <ImportUploadScreen /> },
  { path: 'subscribers/import/:importId', element: <ImportBatchScreen /> },
];

export const SHELL_ROUTES: Entry[] = [
  { path: 'subscribers', element: <SubscribersScreen /> },
  { path: 'subscribers/groups', element: <GroupsScreen /> },
  { path: 'subscribers/groups/:id', element: <GroupDetailScreen /> },
  { path: 'subscribers/:id', element: <SubscriberDetailScreen /> },
  { path: 'broadcasts', element: <BroadcastsScreen /> },
  { path: 'broadcasts/new', element: <ComposerScreen /> },
  { path: 'broadcasts/templates', element: <TemplatesScreen /> },
  { path: 'broadcasts/templates/new', element: <TemplateEditorScreen /> },
  { path: 'broadcasts/templates/:id', element: <TemplateEditorScreen /> },
  { path: 'broadcasts/:id', element: <BroadcastReportScreen /> },
  { path: 'setup/test-email', element: <TestEmailScreen /> },
  { path: 'files', element: <FilesScreen /> },
  { path: 'files/:id', element: <FileDetailScreen /> },
  { path: 'file-log', element: <FileLogScreen /> },
  { path: 'inbound', element: <InboundScreen /> },
  { path: 'settings', element: <SettingsScreen /> },
];

/** Every path the signed-in app answers, `index` as '' (the walk test fills `:param`s itself). */
export const ALL_ROUTE_PATHS: string[] = ['', ...IMPORT_ROUTES.map((r) => r.path), ...SHELL_ROUTES.map((r) => r.path)];

export function AppRoutes() {
  return (
    <Routes>
      <Route element={<ImportShell />}>
        {IMPORT_ROUTES.map((r) => <Route key={r.path} path={r.path} element={r.element} />)}
      </Route>
      <Route element={<Shell />}>
        <Route index element={<HomeScreen />} />
        {SHELL_ROUTES.map((r) => <Route key={r.path} path={r.path} element={r.element} />)}
        {/* An unknown path is the owner's typo, not an error page: send them home. */}
        <Route path="*" element={<Navigate to="/" replace />} />
      </Route>
    </Routes>
  );
}
