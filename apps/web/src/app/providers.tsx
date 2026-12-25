/**
 * apps/web/src/app/providers.tsx — the signed-in providers every screen shares: the setup state and
 * the assistant engine (which reads it). Mounted once by the route table; a screen rendered on its
 * own (a test, a shell mounted directly) gets them from `AppProviders` itself, never twice.
 */
import type { ReactNode } from 'react';
import { Outlet } from 'react-router-dom';
import { BusinessChanged } from '../components/shell/BusinessChanged.tsx';
import { SessionEnded } from '../components/SignInAgain.tsx';
import { AssistantProvider, useAssistantOptional } from '../lib/assistant.tsx';
import { SetupProvider, useSetupOptional } from '../lib/setup.tsx';

function WithAssistant({ children }: { children: ReactNode }) {
  return useAssistantOptional() ? <>{children}</> : <AssistantProvider>{children}</AssistantProvider>;
}

export function AppProviders({ children }: { children?: ReactNode }) {
  const body = <WithAssistant>{children ?? <Outlet />}</WithAssistant>;
  return useSetupOptional() ? body : <SetupProvider>{body}<BusinessChanged /><SessionEnded /></SetupProvider>;
}
