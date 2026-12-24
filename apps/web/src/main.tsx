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
import { BrowserRouter } from 'react-router-dom';

import './styles/tokens.css';
import './styles/app.css';
import './styles/setup.css';
import './styles/assistant.css';
import './styles/designer.css';
import './styles/pictures.css';
import './styles/growth.css';
import './styles/campaigns.css';
import './styles/account.css';
import './styles/people.css';
import './styles/integrations.css';
import './styles/preferences.css';
import './styles/forms.css';
import './styles/print.css';

import { AuthProvider, ToastProvider, useAuth } from './lib/hooks.tsx';
import { Loading } from './components/primitives.tsx';
import { SignOutGuard } from './components/LeaveGuard.tsx';
import { AppRoutes } from './app/routes.tsx';
import { LoginScreen } from './pages/Login.tsx';
import * as he from './i18n/he.ts';

function App() {
  const { state } = useAuth();

  if (state.status === 'loading') {
    return <div className="boot"><Loading label={he.shell.loading} /></div>;
  }
  if (state.status === 'anonymous') return <LoginScreen />;

  return <><AppRoutes /><SignOutGuard /></>;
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
