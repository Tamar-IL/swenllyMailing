/**
 * apps/api/src/http/routes.manifest.ts — the single list of every `/api/**` route.
 *
 * Architecture §8 names this file and architecture §5 says why it exists:
 *
 *   > **AC-D2 specifically.** For every `GET`/`POST` route under `/api/`, drive it with tenant
 *   > A's session against a resource id owned by tenant B and assert 404. This is a
 *   > table-driven test over the route manifest, **so a new route without the check fails**.
 *
 * Two gates read this file:
 *   - `test/acceptance/AC-D2.tenant-isolation.test.ts` drives every entry.
 *   - `test/arch/routes.test.ts` asserts that the set of routes Fastify actually knows about is
 *     exactly this set, so a route registered anywhere else fails the build rather than escaping
 *     the isolation test quietly.
 */
import type { AnyRoute } from './kernel.ts';
import { AUTH_ROUTES } from './routes/auth.ts';
import { DASHBOARD_ROUTES } from './routes/dashboard.ts';
import { IMPORT_ROUTES } from './routes/imports.ts';
import { GROUP_ROUTES } from './routes/groups.ts';
import { TEMPLATE_ROUTES } from './routes/templates.ts';
import { TEST_SEND_ROUTES } from './routes/testSends.ts';
import { SETUP_ROUTES } from './routes/setup.ts';
import { DESIGN_ROUTES } from './routes/design.ts';
import { PICTURE_ROUTES } from './routes/pictures.ts';
import { AUTOMATION_ROUTES } from './routes/automations.ts';
import { FORM_ROUTES } from './routes/forms.ts';
import { PREFERENCE_ROUTES } from './routes/preferences.ts';
import { GROWTH_ROUTES } from './routes/growth.ts';
import { CAMPAIGN_ROUTES } from './routes/campaigns.ts';
import { PEOPLE_ROUTES } from './routes/people.ts';
import { API_KEY_ROUTES } from './routes/apiKeys.ts';
import { REPORT_ROUTES } from './routes/reports.ts';
import { WEBHOOK_ROUTES } from './routes/webhooksOut.ts';

import { ASSISTANT_ROUTES } from './routes/assistant.ts';
import { ACCOUNT_ROUTES } from './routes/account.ts';
import { TEAM_ROUTES } from './routes/team.ts';
import { SENDING_ROUTES } from './routes/sending.ts';

export const API_ROUTES: readonly AnyRoute[] = [
  ...AUTH_ROUTES, ...DASHBOARD_ROUTES, ...IMPORT_ROUTES, ...DESIGN_ROUTES, ...PICTURE_ROUTES, ...GROWTH_ROUTES, ...FORM_ROUTES, ...PEOPLE_ROUTES, ...CAMPAIGN_ROUTES, ...AUTOMATION_ROUTES, ...GROUP_ROUTES, ...TEMPLATE_ROUTES, ...TEST_SEND_ROUTES, ...SETUP_ROUTES, ...ASSISTANT_ROUTES, ...TEAM_ROUTES, ...ACCOUNT_ROUTES, ...SENDING_ROUTES,
  ...API_KEY_ROUTES, ...WEBHOOK_ROUTES, ...REPORT_ROUTES, ...PREFERENCE_ROUTES,
];

/** `METHOD /url` for every entry — the form the arch test compares against Fastify's own table. */
export const routeKeys = (routes: readonly AnyRoute[] = API_ROUTES): string[] =>
  routes.map((r) => `${r.method} ${r.url}`).sort();
