/**
 * apps/web/test/ft2-routes.dom.test.tsx — "הגדרה ידנית is on EVERY screen" (founder; doc 24 P3-M1).
 *
 * The first version of this check rendered only `Shell`, so it passed while the two import screens
 * (their own shell) had no button. This one walks the route table itself (`app/routes.tsx`), so a
 * route added later, in either shell, is covered the day it is added. Every API call is a 404: the
 * button must not depend on any screen's data.
 */
import { rtl, React, router, hooks, installFetch } from './helpers/dom.tsx';
import { describe, it, afterEach } from 'node:test';
import assert from 'node:assert/strict';

const { render, cleanup, waitFor } = rtl;
const { MemoryRouter } = router;
const { AppRoutes, ALL_ROUTE_PATHS, IMPORT_ROUTES, SHELL_ROUTES } = await import('../src/app/routes.tsx');
const hs = await import('../src/i18n/heSetup.ts');

const SignedIn = ({ children }: { children: React.ReactNode }) =>
  hooks.useAuth().state.status === 'signedIn' ? <>{children}</> : null;

const concrete = (path: string) => `/${path.replace(/:[A-Za-z]+/g, 'abc')}`;
afterEach(() => cleanup());

describe('the manual setup button on every route', () => {
  it('the table lists every screen (a guard against the walk silently walking nothing)', () => {
    assert.ok(ALL_ROUTE_PATHS.length >= 19, `only ${ALL_ROUTE_PATHS.length} routes`);
    assert.ok(IMPORT_ROUTES.length >= 2 && SHELL_ROUTES.length >= 15);
    assert.ok(ALL_ROUTE_PATHS.includes('subscribers/import/:importId'));
  });

  for (const path of [...ALL_ROUTE_PATHS.map(concrete), '/not-a-real-page']) {
    it(`${path}: a visible, text-labelled button-link to /#setup`, async () => {
      installFetch({});
      const ui = render(
        <hooks.ToastProvider><hooks.AuthProvider>
          <MemoryRouter initialEntries={[path]}><SignedIn><AppRoutes /></SignedIn></MemoryRouter>
        </hooks.AuthProvider></hooks.ToastProvider>,
      );
      await waitFor(() => assert.equal(ui.getAllByRole('link', { name: hs.setupNav.manualButton }).length, 1));
      const btn = ui.getByRole('link', { name: hs.setupNav.manualButton });
      assert.equal(btn.getAttribute('href'), '/#setup');
      assert.ok(btn.className.includes('btn--secondary'), 'a secondary button, not a bare text link');
      assert.equal(btn.closest('[role="menu"]'), null, 'never in a menu');
    });
  }
});
