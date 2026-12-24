/**
 * apps/web/src/main.tsx — the entry point and the router.
 *
 * The gate is here rather than per-route: `<App>` renders the login screen for an anonymous
 * visitor and the shell for a signed-in one, so there is no route in the table that could be
 * reached without a session. A per-route guard is the version of this that gets forgotten on the
 * seventeenth route.
 *
 * The language is chosen and its words loaded BEFORE the app is imported (design 27 §2): `<html lang dir>` is set before the
 * first render, and words read at module level are the right ones. No top-level await: the word chunk imports from this one,
 * and awaiting it while this module is still evaluating would never finish.
 */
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

import { loadWords } from './i18n/index.ts';
import { storedLang } from './i18n/lang.ts';

async function boot(): Promise<void> {
  // The English chunk failing to load must not leave a white page: Hebrew is always here.
  await loadWords(storedLang()).catch(() => loadWords('he'));
  const { start } = await import('./app/start.tsx');
  start();
}
void boot();
