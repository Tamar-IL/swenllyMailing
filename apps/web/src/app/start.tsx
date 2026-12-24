/** The app itself. Imported by `main.tsx` only after the words are loaded. */
import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { BrowserRouter } from 'react-router-dom';
import { AuthProvider, ToastProvider, useAuth } from '../lib/hooks.tsx';
import { Loading } from '../components/primitives.tsx';
import { SignOutGuard } from '../components/LeaveGuard.tsx';
import { AppRoutes } from './routes.tsx';
import { LoginScreen } from '../pages/Login.tsx';
import { main as he } from '../i18n/index.ts';

function App() {
  const { state } = useAuth();

  if (state.status === 'loading') {
    return <div className="boot"><Loading label={he.shell.loading} /></div>;
  }
  if (state.status === 'anonymous') return <LoginScreen />;

  return <><AppRoutes /><SignOutGuard /></>;
}

export function start(): void {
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
}
