/** Opening a business: everything the last one left in this browser is dropped and the page starts again, so nothing of one can show in the other. */
import { clearAssistantBrowserState } from './assistantLog.ts';

export function openBusiness(path = '/', start: (path: string) => void = (p) => window.location.assign(p)): void {
  clearAssistantBrowserState();
  try { window.sessionStorage.clear(); } catch { /* storage is blocked: there was nothing to drop */ }
  start(path);
}
