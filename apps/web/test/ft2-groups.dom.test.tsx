/**
 * apps/web/test/ft2-groups.dom.test.tsx — the groups screens in a real DOM with a scripted API:
 * list, create (one request however many clicks), delete refused as `group_in_use`, and the manual
 * add/remove flow through preview -> commit with the 409 `review_changed` re-preview.
 */
import { rtl, React, router, hooks, he, installFetch, calls, wait } from './helpers/dom.tsx';
import { describe, it, afterEach } from 'node:test';
import assert from 'node:assert/strict';

const { render, cleanup, fireEvent, waitFor, within } = rtl;
const { MemoryRouter, Route, Routes } = router;
const { Toast } = await import('../src/components/primitives.tsx');
const hg = await import('../src/i18n/heGrowth.ts');
const { GroupsScreen } = await import('../src/pages/Groups.tsx');
const { GroupDetailScreen } = await import('../src/pages/GroupDetail.tsx');

const G1 = '11111111-1111-4111-8111-111111111111';
const S1 = '22222222-2222-4222-8222-222222222221';
const S2 = '22222222-2222-4222-8222-222222222222';

const group = (over: Record<string, unknown> = {}) => ({
  id: G1, name: 'VIP לקוחות', nameOrigin: 'owner_typed', createdByAssistant: false, ownerSaved: true,
  createdAt: '2026-12-01T10:00:00Z', archivedAt: null, members: 84, active: 40, pending: 44, sendable: 40, ...over,
});
const member = (id: string, email: string) => ({ subscriberId: id, email, status: 'ACTIVE', addedAt: '2026-12-02T10:00:00Z', source: 'manual' });

const mount = (path: string) => render(
  <hooks.ToastProvider><hooks.AuthProvider>
    <MemoryRouter initialEntries={[path]}>
      <Routes>
        <Route path="subscribers/groups" element={<GroupsScreen />} />
        <Route path="subscribers/groups/:id" element={<GroupDetailScreen />} />
      </Routes>
    </MemoryRouter>
    <Toast />
  </hooks.AuthProvider></hooks.ToastProvider>,
);

afterEach(() => cleanup());

describe('groups list', () => {
  it('shows members, active and pending as three separate numbers, with the standing sentence', async () => {
    installFetch({ '/api/groups': () => ({ json: { groups: [group()] } }) });
    const ui = mount('/subscribers/groups');
    await ui.findAllByText('VIP לקוחות');
    for (const h of [he.groups.columns.members, he.groups.columns.active, he.groups.columns.pending]) {
      assert.ok(ui.getAllByText(h).length > 0, h);
    }
    ui.getByText(he.groups.standing);
    // A group name is user text: direction resolved per name, so a Latin/Hebrew mix cannot scramble the row.
    assert.equal(ui.getAllByText('VIP לקוחות')[0]!.closest('[dir]')?.getAttribute('dir'), 'auto');
    // The second-level toggle is present and the current view is marked.
    assert.equal(ui.getByRole('link', { name: he.subnav.groups }).getAttribute('aria-current'), 'page');
  });

  it('the empty state says what a group is and offers the one move', async () => {
    installFetch({ '/api/groups': () => ({ json: { groups: [] } }) });
    const ui = mount('/subscribers/groups');
    await ui.findByText(he.groups.emptyTitle);
    ui.getByText(he.groups.mentalModel);
  });

  it('a failed load is an error with a retry, never a blank screen', async () => {
    installFetch({ '/api/groups': () => ({ status: 500, json: { error: 'x' } }) });
    const ui = mount('/subscribers/groups');
    await ui.findByText(he.errors.loadFailed);
    ui.getByRole('button', { name: he.errors.retry });
  });

  it('create: the field has a real label, a double click sends ONE request, and a taken name stays in the dialog', async () => {
    const log = installFetch({
      '/api/groups': () => ({ json: { groups: [] } }),
      'POST /api/groups': async () => { await wait(30); return { status: 409, json: { error: 'group_name_taken' } }; },
    });
    const ui = mount('/subscribers/groups');
    fireEvent.click((await ui.findAllByRole('button', { name: he.groups.newGroup }))[0]!);
    const input = await ui.findByLabelText(he.groups.nameLabel) as HTMLInputElement;
    fireEvent.change(input, { target: { value: 'לקוחות' } });
    const submit = ui.getByRole('button', { name: he.groups.create });
    fireEvent.click(submit); fireEvent.click(submit); fireEvent.click(submit);
    await ui.findByText(he.groups.nameErrors['group_name_taken']!);
    assert.equal(calls(log, 'POST', '/api/groups').length, 1);
    assert.equal(input.value, 'לקוחות', 'what the owner typed is kept');
  });

  it('create: each name refusal is its own sentence', async () => {
    for (const [code, copy] of [['reserved_group_name', he.groups.nameErrors['reserved_group_name']], ['name_too_long', he.groups.nameErrors['name_too_long']]] as const) {
      installFetch({
        '/api/groups': () => ({ json: { groups: [] } }),
        'POST /api/groups': () => ({ status: 400, json: { error: code } }),
      });
      const ui = mount('/subscribers/groups');
      fireEvent.click((await ui.findAllByRole('button', { name: he.groups.newGroup }))[0]!);
      fireEvent.change(await ui.findByLabelText(he.groups.nameLabel), { target: { value: 'כולם' } });
      fireEvent.click(ui.getByRole('button', { name: he.groups.create }));
      await ui.findByText(copy!);
      cleanup();
    }
  });
});

describe('group detail: delete, archive', () => {
  const base = (extra: Record<string, never | ((r: { body: unknown }) => { status?: number; json: unknown })> = {}) => installFetch({
    [`/api/groups/${G1}`]: () => ({ json: { group: group() } }),
    [`/api/groups/${G1}/members`]: () => ({ json: { rows: [member(S1, 'a@example.com')], total: 1, page: 1 } }),
    ...extra as Record<string, never>,
  });

  const use = (how: string, name: string | null, over: Record<string, unknown> = {}) => ({ how, id: `${how}-1`, name, status: null, at: null, blocksDelete: false, ...over });
  const uses = (list: unknown[] = [], over: Record<string, unknown> = {}) => ({ json: { uses: list, sentTo: 0, canDelete: true, digest: 'd'.repeat(64), ...over } });

  it('one line for each thing that uses the group, saying every place in it, and the number above counts the lines', async () => {
    const twice = ['automation_starts', 'automation_changes', 'automation_asks'].map((how) => use(how, 'סדרת פתיחה', { id: 'a1', blocksDelete: true }));
    base({ [`/api/groups/${G1}/uses`]: () => uses([...twice, use('rule', 'בני ברק', { id: 'g9', blocksDelete: true }), use('topic', 'עלונים', { id: G1 }), use('topic', 'מבצעים', { id: G1 })], { canDelete: false }) } as never);
    const ui = mount(`/subscribers/groups/${G1}`);
    fireEvent.click(await ui.findByRole('button', { name: he.groups.delete }));
    const dialog = within(await ui.findByRole('dialog'));
    await dialog.findByText(hg.uses.intro(4));
    assert.equal(dialog.getAllByRole('listitem').length, 4); assert.equal(dialog.getAllByText('סדרת פתיחה').length, 1);
    dialog.getByText(twice.map((u) => hg.uses.place[u.how]).join(' '));
  });
  it('archive shows what uses the group and what will happen to each, and sends back the list it showed', async () => {
    const all = Object.keys(hg.uses.archived).map((how) => use(how, how === 'import' ? null : `שם ${how}`, how === 'import' || how === 'mailing' ? { at: '2026-12-13T10:00:00Z', status: how === 'mailing' ? 'scheduled' : null } : {}));
    const log = base({ [`/api/groups/${G1}/uses`]: () => uses(all), [`POST /api/groups/${G1}/archive`]: () => ({ json: { group: group({ archivedAt: '2026-12-13T10:00:00Z' }) } }) } as never);
    const ui = mount(`/subscribers/groups/${G1}`);
    fireEvent.click(await ui.findByRole('button', { name: he.groups.archive }));
    const dialog = within(ui.getByRole('dialog'));
    await dialog.findByText(hg.uses.intro(all.length));
    for (const [how, effect] of Object.entries(hg.uses.archived)) { dialog.getByText(effect); if (how !== 'import') dialog.getByText(`שם ${how}`); }
    assert.equal(calls(log, 'POST', `/api/groups/${G1}/archive`).length, 0, 'nothing before the owner says so');
    fireEvent.click(dialog.getByRole('button', { name: he.groups.archive }));
    await waitFor(() => assert.deepEqual(calls(log, 'POST', `/api/groups/${G1}/archive`)[0]!.body, { usesDigest: 'd'.repeat(64) }));
  });

  it('something began to use it in between: the new list is shown and nothing is archived until it is confirmed', async () => {
    let n = 0;
    const log = base({ [`/api/groups/${G1}/uses`]: () => uses(), [`POST /api/groups/${G1}/archive`]: () => (n++ === 0
      ? { status: 409, json: { error: 'group_uses_changed', ...uses([use('form', 'טופס חדש')], { digest: 'e'.repeat(64) }).json } } : { json: { group: group() } }) } as never);
    const ui = mount(`/subscribers/groups/${G1}`);
    fireEvent.click(await ui.findByRole('button', { name: he.groups.archive }));
    const dialog = within(ui.getByRole('dialog'));
    await dialog.findByText(hg.uses.none);
    fireEvent.click(dialog.getByRole('button', { name: he.groups.archive }));
    await dialog.findByText(hg.uses.changed); dialog.getByText('טופס חדש');
    fireEvent.click(dialog.getByRole('button', { name: he.groups.archive }));
    await waitFor(() => assert.equal((calls(log, 'POST', `/api/groups/${G1}/archive`)[1]!.body as { usesDigest: string }).usesDigest, 'e'.repeat(64)));
  });

  it('a group that cannot be deleted says what stops it and offers the archive; one only the history holds says that', async () => {
    base({ [`/api/groups/${G1}/uses`]: () => uses([use('automation_starts', 'סדרה', { blocksDelete: true }), use('form', 'טופס')], { canDelete: false }) } as never);
    const ui = mount(`/subscribers/groups/${G1}`);
    fireEvent.click(await ui.findByRole('button', { name: he.groups.delete }));
    const dialog = within(ui.getByRole('dialog'));
    await dialog.findByText(hg.uses.stuck); dialog.getByText(hg.uses.blocks); dialog.getByText('סדרה');
    assert.equal(dialog.queryAllByRole('button', { name: he.groups.deleteAction }).length, 0, 'delete is not offered');
    fireEvent.click(dialog.getByRole('button', { name: hg.uses.archiveInstead }));
    dialog.getByText(hg.uses.archived['automation_starts']!);
    cleanup();
    base({ [`/api/groups/${G1}/uses`]: () => uses([], { canDelete: false, sentTo: 2 }) } as never);
    const again = mount(`/subscribers/groups/${G1}`);
    fireEvent.click(await again.findByRole('button', { name: he.groups.delete }));
    await again.findByText(he.interpolate(he.groups.inUseBody, { name: 'VIP לקוחות' }).join(''));
  });

  it('a plain delete goes back to the list and says members stayed', async () => {
    const log = base({ [`/api/groups/${G1}/uses`]: () => uses(), [`DELETE /api/groups/${G1}`]: () => ({ json: { deleted: true, draftsCleared: 0 } }), '/api/groups': () => ({ json: { groups: [] } }) } as never);
    const ui = mount(`/subscribers/groups/${G1}`);
    await ui.findAllByText('a@example.com');
    fireEvent.click(ui.getByRole('button', { name: he.groups.delete }));
    await ui.findByText(he.interpolate(he.groups.deleteConfirm, { name: 'VIP לקוחות' }).join(''));
    fireEvent.click(ui.getByRole('button', { name: he.groups.deleteAction }));
    await ui.findByText(he.groups.emptyTitle);
    assert.equal(calls(log, 'DELETE', `/api/groups/${G1}`).length, 1);
  });

  it('S-3: the confirmation names the drafts that lose their audience and the toast reports draftsCleared', async () => {
    base({
      [`/api/groups/${G1}/uses`]: () => uses([use('draft', 'טיוטה א', { status: 'draft' })]),
      [`DELETE /api/groups/${G1}`]: () => ({ json: { deleted: true, draftsCleared: 3 } }),
      '/api/groups': () => ({ json: { groups: [] } }),
    } as never);
    const ui = mount(`/subscribers/groups/${G1}`);
    await ui.findAllByText('a@example.com');
    fireEvent.click(ui.getByRole('button', { name: he.groups.delete }));
    await ui.findByText('טיוטה א'); ui.getByText(hg.uses.deleted['draft']!);
    fireEvent.click(ui.getByRole('button', { name: he.groups.deleteAction }));
    await ui.findByText(he.interpolate(he.groups.deletedWithDrafts, { n: 3 }).join(''));
  });
});

describe('group detail: members, preview -> commit', () => {
  const setup = (commit: (n: number, body: Record<string, unknown> | undefined) => { status?: number; json: unknown }) => {
    let previews = 0; let commits = 0;
    const log = installFetch({
      [`/api/groups/${G1}`]: () => ({ json: { group: group() } }),
      [`/api/groups/${G1}/members`]: () => ({ json: { rows: [member(S1, 'a@example.com')], total: 1, page: 1 } }),
      '/api/subscribers': () => ({ json: { rows: [{ id: S2, email: 'new@example.com', status: 'ACTIVE', name: null }], nextCursor: null, total: 1 } }),
      [`POST /api/groups/${G1}/members/preview`]: () => {
        previews += 1;
        return { json: { groupId: G1, effect: { added: previews + 1, alreadyIn: 0, removed: 0, notIn: 0, addActive: previews + 1, addPending: 0 }, reviewDigest: `digest-${previews}` } };
      },
      [`POST /api/groups/${G1}/members`]: ({ body }) => { commits += 1; return commit(commits, body); },
    });
    return log;
  };

  it('manual add: nothing is committed before the owner confirms the preview, and the commit echoes its digest', async () => {
    const log = setup(() => ({ json: { ok: true, effect: { added: 2, alreadyIn: 0, removed: 0, notIn: 0, addActive: 2, addPending: 0 } } }));
    const ui = mount(`/subscribers/groups/${G1}`);
    await ui.findAllByText('a@example.com');
    fireEvent.click(ui.getAllByRole('button', { name: he.groups.addMembers })[0]!);
    const pick = await ui.findByLabelText('new@example.com') as HTMLInputElement;
    fireEvent.click(pick);
    fireEvent.click(ui.getByRole('button', { name: he.groups.addNext }));
    await ui.findByText(he.interpolate(he.groups.previewAdd, { added: 2, alreadyIn: 0 }).join(''));
    assert.equal(calls(log, 'POST', `/api/groups/${G1}/members`).length, 0, 'a preview commits nothing');
    const confirm = ui.getByRole('button', { name: he.groups.confirmAdd });
    fireEvent.click(confirm); fireEvent.click(confirm);
    await waitFor(() => assert.equal(calls(log, 'POST', `/api/groups/${G1}/members`).length, 1));
    const c = calls(log, 'POST', `/api/groups/${G1}/members`)[0]!;
    assert.equal(c.body!['reviewDigest'], 'digest-1');
    assert.deepEqual(c.body!['add'], [S2]);
    await ui.findByText(he.interpolate(he.groups.addedToast, { n: 2, name: 'VIP לקוחות' }).join(''));
  });

  it('409 review_changed re-shows a FRESH preview with a notice, and the next commit uses the new digest', async () => {
    const log = setup((n) => (n === 1
      ? { status: 409, json: { error: 'review_changed' } }
      : { json: { ok: true, effect: { added: 3, alreadyIn: 0, removed: 0, notIn: 0, addActive: 3, addPending: 0 } } }));
    const ui = mount(`/subscribers/groups/${G1}`);
    await ui.findAllByText('a@example.com');
    fireEvent.click(ui.getAllByRole('button', { name: he.groups.addMembers })[0]!);
    fireEvent.click(await ui.findByLabelText('new@example.com'));
    fireEvent.click(ui.getByRole('button', { name: he.groups.addNext }));
    fireEvent.click(await ui.findByRole('button', { name: he.groups.confirmAdd }));
    // Re-previewed: the second preview says 3, and the owner is told nothing was changed.
    await ui.findByText(he.interpolate(he.groups.previewAdd, { added: 3, alreadyIn: 0 }).join(''));
    ui.getByText(he.groups.reviewChanged);
    assert.equal(calls(log, 'POST', `/api/groups/${G1}/members/preview`).length, 2);
    fireEvent.click(ui.getByRole('button', { name: he.groups.confirmAdd }));
    await waitFor(() => assert.equal(calls(log, 'POST', `/api/groups/${G1}/members`).length, 2));
    assert.equal(calls(log, 'POST', `/api/groups/${G1}/members`)[1]!.body!['reviewDigest'], 'digest-2');
  });

  it('remove from the group previews first, says the person stays on the list, and commits remove only', async () => {
    const log = installFetch({
      [`/api/groups/${G1}`]: () => ({ json: { group: group() } }),
      [`/api/groups/${G1}/members`]: (r) => (r.method === 'GET'
        ? { json: { rows: [member(S1, 'a@example.com')], total: 1, page: 1 } }
        : { json: { ok: true, effect: { added: 0, alreadyIn: 0, removed: 1, notIn: 0, addActive: 0, addPending: 0 } } }),
      [`POST /api/groups/${G1}/members/preview`]: () => ({ json: { groupId: G1, effect: { added: 0, alreadyIn: 0, removed: 1, notIn: 0, addActive: 0, addPending: 0 }, reviewDigest: 'rd' } }),
    });
    const ui = mount(`/subscribers/groups/${G1}`);
    await ui.findAllByText('a@example.com');
    fireEvent.click(ui.getAllByRole('button', { name: he.groups.removeFromGroup })[0]!);
    await ui.findByText(he.groups.removeNote);
    fireEvent.click(ui.getByRole('button', { name: he.groups.confirmRemove }));
    await waitFor(() => assert.equal(calls(log, 'POST', `/api/groups/${G1}/members`).length, 1));
    const body = calls(log, 'POST', `/api/groups/${G1}/members`)[0]!.body!;
    assert.deepEqual(body['remove'], [S1]);
    assert.deepEqual(body['add'], []);
    assert.equal(body['reviewDigest'], 'rd');
  });

  it('an archived group cannot be changed: no add, no remove', async () => {
    installFetch({
      [`/api/groups/${G1}`]: () => ({ json: { group: group({ archivedAt: '2026-12-10T10:00:00Z' }) } }),
      [`/api/groups/${G1}/members`]: () => ({ json: { rows: [member(S1, 'a@example.com')], total: 1, page: 1 } }),
    });
    const ui = mount(`/subscribers/groups/${G1}`);
    await ui.findAllByText('a@example.com');
    ui.getByText(he.groups.archivedNote);
    assert.equal(ui.queryByRole('button', { name: he.groups.addMembers }), null);
    assert.equal(ui.queryByRole('button', { name: he.groups.removeFromGroup }), null);
  });

  it('an assistant proposal is saved with its digest, not by a bare click', async () => {
    const log = installFetch({
      [`/api/groups/${G1}`]: () => ({ json: { group: group({ ownerSaved: false, createdByAssistant: true, contentDigest: 'gd-1' }) } }),
      [`/api/groups/${G1}/members`]: () => ({ json: { rows: [], total: 0, page: 1 } }),
      [`POST /api/groups/${G1}/save`]: () => ({ json: { group: group() } }),
    });
    const ui = mount(`/subscribers/groups/${G1}`);
    fireEvent.click(await ui.findByRole('button', { name: he.groups.save }));
    await waitFor(() => assert.equal(calls(log, 'POST', `/api/groups/${G1}/save`).length, 1));
    assert.equal(calls(log, 'POST', `/api/groups/${G1}/save`)[0]!.body!['contentDigest'], 'gd-1');
  });
});
