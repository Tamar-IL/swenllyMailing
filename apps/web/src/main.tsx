/**
 * apps/web/src/main.tsx — the entry point and the router.
 *
 * The gate is here rather than per-route: `<App>` renders the login screen for an anonymous
 * visitor and the shell for a signed-in one, so there is no route in the table that could be
 * reached without a session. A per-route guard is the version of this that gets forgotten on the
 * seventeenth route.
 *
 * `BrowserRouter` and not a hash router: the API serves `index.html` for every non-`/api` GET
 * (see `apps/api/src/http/routes/webapp.ts`), so real paths work on a refresh.
 */
import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { BrowserRouter, Navigate, Route, Routes } from 'react-router-dom';

import './styles/tokens.css';
import './styles/app.css';
import './styles/setup.css';
import './styles/print.css';

import { AuthProvider, ToastProvider, useAuth } from './lib/hooks.tsx';
import { Loading } from './components/primitives.tsx';
import { Shell } from './app/Shell.tsx';
import { LoginScreen } from './pages/Login.tsx';
import { HomeScreen } from './pages/Home.tsx';
import { SubscribersScreen } from './pages/Subscribers.tsx';
import { SubscriberDetailScreen } from './pages/SubscriberDetail.tsx';
import { BroadcastsScreen } from './pages/Broadcasts.tsx';
import { BroadcastReportScreen } from './pages/BroadcastReport.tsx';
import { ComposerScreen } from './pages/Composer.tsx';
import { GroupsScreen } from './pages/Groups.tsx';
import { GroupDetailScreen } from './pages/GroupDetail.tsx';
import { TemplatesScreen } from './pages/Templates.tsx';
import { TemplateEditorScreen } from './pages/TemplateEditor.tsx';
import { FilesScreen } from './pages/Files.tsx';
import { FileDetailScreen } from './pages/FileDetail.tsx';
import { FileLogScreen } from './pages/FileLog.tsx';
import { InboundScreen } from './pages/Inbound.tsx';
import { SettingsScreen } from './pages/Settings.tsx';
import { ImportShell } from './components/import.tsx';
import { ImportUploadScreen } from './pages/ImportUpload.tsx';
import { ImportBatchScreen } from './pages/ImportBatch.tsx';
import * as he from './i18n/he.ts';

function App() {
  const { state } = useAuth();

  if (state.status === 'loading') {
    return <div className="boot"><Loading label={he.shell.loading} /></div>;
  }
  if (state.status === 'anonymous') return <LoginScreen />;

  return (
    <Routes>
      {/* The import steps are a full-screen flow with no sidebar (visual 23 §6). */}
      <Route element={<ImportShell />}>
        <Route path="subscribers/import" element={<ImportUploadScreen />} />
        <Route path="subscribers/import/:importId" element={<ImportBatchScreen />} />
      </Route>
      <Route element={<Shell />}>
        <Route index element={<HomeScreen />} />
        <Route path="subscribers" element={<SubscribersScreen />} />
        <Route path="subscribers/groups" element={<GroupsScreen />} />
        <Route path="subscribers/groups/:id" element={<GroupDetailScreen />} />
        <Route path="subscribers/:id" element={<SubscriberDetailScreen />} />
        <Route path="broadcasts" element={<BroadcastsScreen />} />
        <Route path="broadcasts/new" element={<ComposerScreen />} />
        <Route path="broadcasts/templates" element={<TemplatesScreen />} />
        <Route path="broadcasts/templates/new" element={<TemplateEditorScreen />} />
        <Route path="broadcasts/templates/:id" element={<TemplateEditorScreen />} />
        <Route path="broadcasts/:id" element={<BroadcastReportScreen />} />
        <Route path="files" element={<FilesScreen />} />
        <Route path="files/:id" element={<FileDetailScreen />} />
        <Route path="file-log" element={<FileLogScreen />} />
        <Route path="inbound" element={<InboundScreen />} />
        <Route path="settings" element={<SettingsScreen />} />
        {/* An unknown path is the owner's typo, not an error page: send them home. */}
        <Route path="*" element={<Navigate to="/" replace />} />
      </Route>
    </Routes>
  );
}

const container = document.getElementById('root');
if (!container) throw new Error('#root is missing from index.html');

createRoot(container).render(
  <StrictMode>
    <BrowserRouter>
      <ToastProvider>
        <AuthProvider>
          <App />
        </AuthProvider>
      </ToastProvider>
    </BrowserRouter>
  </StrictMode>,
);
