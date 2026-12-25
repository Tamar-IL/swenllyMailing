/**
 * apps/web/test/helpers/draftServer.ts — drafts and sessions, kept by the server's own rules, with a network that can fail.
 *
 * A save is applied when it ARRIVES and answered when it is ANSWERED; the two are separate, so a test can lose either.
 * It also watches for what must never happen: a change nobody on the page has seen being written over, a write under
 * somebody else's session, and two drafts for one message.
 */
import { installFetch, me, type Call, type Handler, type Reply } from './dom.tsx';

export type Row = { id: string; /** The business. */ owner: string; subject: string; bodyText: string; design: unknown; unfinished: unknown; subjectB: string | null; contentVersion: number; locked: boolean; clientKey: string | null; ready?: { at: string; by: string } | null; returned?: { at: string; by: string; note: string | null } | null };
export type Fate = 'ok' | 'lost' | 'dropped' | '500' | '502' | 'page' | 'refused';
export type Write = { row: string; text: string; by: 'page' | 'elsewhere'; late?: true };
type Person = typeof me;
export const textOf = (r: { subject: string; bodyText: string }): string => `${r.subject}|${r.bodyText}`;
/** Me, with another of my businesses open. */
export const elsewhereMe: Person = { ...me, tenant: { ...me.tenant, id: '99999999-0000-4000-8000-000000000009' } };
export const other: Person = { ...me, user: { ...me.user, id: 'u2', email: 'two@example.com' }, tenant: { ...me.tenant, id: 't2' } };

export function draftServer(first: Partial<Row> = {}) {
  const rows = new Map<string, Row>(), writes: Write[] = [], wrong: string[] = [], waiting: { run: (f: Fate) => void; arrive: () => void }[] = [];
  let n = 0, token = 0, late = false;
  const st = {
    session: { who: me as Person, csrf: 'csrf' } as { who: Person; csrf: string } | null,
    /** With `held`, a save waits for `waiting[i].run(fate)`; `arrive()` is a save that lands after its page was closed. Without, `fate` decides at once. */
    held: false, fate: 'ok' as Fate,
    /** What the owner has been shown of the drafts: a foreign change not in here must not be written over. */
    seen: new Set<string>(),
  };
  const put = (r: Row, by: Write['by']) => writes.push({ row: r.id, text: textOf(r), by, ...(late ? { late } : {}) });
  const make = (v: Partial<Row>): Row => {
    n += 1;
    const r: Row = { id: `dddddddd-0000-4000-8000-${String(n).padStart(12, '0')}`, owner: me.tenant.id, subject: 'שלום', bodyText: 'ראשון', design: null, unfinished: null, subjectB: null, contentVersion: 1, locked: false, clientKey: null, ...v };
    rows.set(r.id, r); return r;
  };
  const row = make(first); put(row, 'page');
  const view = (r: Row) => ({
    id: r.id, status: 'draft', contentVersion: r.contentVersion, contentDigest: 'x', subject: r.subject, bodyText: r.bodyText, bodyHtml: null, design: r.design, unfinished: r.unfinished,
    subjectB: r.subjectB, automationId: null, resumable: false, alreadyReceived: 0, remaining: 0, sendLockedAt: r.locked ? '2026-12-01T00:00:00Z' : null, fromTemplateId: null, aiAssisted: false, ready: r.ready ?? null, returned: r.returned ?? null,
    audience: { kind: null, groupId: null, groupName: null, groupArchived: false, groupGone: false, choiceRequired: false, sendable: 7, excluded: { pending: 0 } },
  });
  const no = (status: number, error: string, more: object = {}): Reply => ({ status, json: { error, ...more } });
  /** As `kernel.ts`: the session first, then the token, then the handler. */
  const guard = (csrf: string | undefined, business: string | undefined, write = true): Reply | null => (st.session === null ? no(401, 'unauthorized')
    : write && csrf !== st.session.csrf ? no(403, 'csrf_invalid') : business !== undefined && business !== st.session.who.tenant.id ? no(409, 'business_changed') : null);
  const save = (apply: (fate: Fate) => Reply): Promise<Reply> | Reply => {
    const settle = (fate: Fate): Reply => {
      if (fate === 'dropped') throw new TypeError('network');
      if (fate === '500') return no(500, 'internal');
      if (fate === 'page') return { json: '<html>blocked</html>' };
      const out = apply(fate);
      if (fate === 'lost') throw new TypeError('network');
      if (fate === '502') return { status: 502, json: '<html>bad gateway</html>' };
      return out;
    };
    if (!st.held) { const f = st.fate; if (f === 'lost' || f === '502') st.fate = 'ok'; return settle(f); }
    return new Promise<Reply>((yes, fail) => { const w = { arrive: () => { late = true; try { apply('ok'); } finally { late = false; } }, run: (f: Fate) => { const at = waiting.indexOf(w); if (at >= 0) waiting.splice(at, 1); try { yes(settle(f)); } catch (e) { fail(e as Error); } } }; waiting.push(w); });
  };
  const patch = (id: string): Handler => ({ body, csrf, business }) => save((fate) => {
    const g = guard(csrf, business); if (g) return g;
    const r = rows.get(id);
    if (!r || r.owner !== st.session!.who.tenant.id) return no(404, 'not_found');
    if (fate === 'refused') return no(400, 'design_invalid');
    if (r.locked) return no(409, 'broadcast_locked');
    if (r.design !== null && body!['design'] === undefined && body!['bodyText'] !== undefined) return no(409, 'draft_is_designed');
    const { baseVersion, audienceKind: _k, audienceGroupId: _g, ...next } = body!;
    if (Object.entries(next).some(([k, v]) => JSON.stringify(v) !== JSON.stringify(r[k as keyof Row]))) {
      if (baseVersion !== undefined && baseVersion !== r.contentVersion) return no(409, 'draft_changed', { contentVersion: r.contentVersion });
      const last = writes.filter((w) => w.row === id).at(-1)!;
      if (last.by === 'elsewhere' && !st.seen.has(last.text)) wrong.push(`"${last.text}" was written over without anybody having seen it`);
      Object.assign(r, next); r.contentVersion += 1; r.ready = null; put(r, 'page');
    }
    return { json: view(r) };
  });
  const lint: Handler = ({ csrf, business }) => guard(csrf, business) ?? { json: { status: 'pass', sendable: true, findings: [], blocking: [], warnings: [] } };
  const routes: Record<string, Handler> = {
    '/api/auth/me': ({ business }) => (guard(undefined, business, false) ?? { json: { ...st.session!.who, csrfToken: st.session!.csrf } }),
    'POST /api/auth/login': ({ body, csrf }) => {
      if (st.session !== null && csrf !== st.session.csrf) return no(403, 'csrf_invalid');
      if (body!['password'] !== 'right') return no(401, 'invalid_credentials');
      api.signIn(api.landsIn ?? me); return { json: { ok: true, csrfToken: st.session!.csrf } };
    },
    'POST /api/auth/logout': () => { st.session = null; return { json: {} }; },
    'POST /api/businesses/switch': ({ body, csrf }) => {
      const g = guard(csrf, undefined); if (g) return g;
      if (api.removed || st.session!.who.user.id !== me.user.id || body!['businessId'] !== me.tenant.id) return no(404, 'not_found');
      api.signIn(me); return { json: { ok: true } };
    },
    '/api/businesses': () => ({ json: { businesses: [...(api.removed ? [] : [{ id: me.tenant.id, name: 'חנות', role: 'owner', active: false }]), { id: elsewhereMe.tenant.id, name: 'ספרייה', role: 'member', active: true }] } }),
    '/api/home': () => ({ json: { counters: { active: 7, pending: 0, unsubscribed: 0, groups: 0, broadcastsSent30d: 0, filesSent30d: 0 }, heartbeat: null, actionStrip: [], checklist: [], lastActivityAt: null } }),
    '/api/settings': () => ({ json: { settings: { commercialLabel: false, senderIdentityLine: 'חנות', unsubscribeIntro: '' }, unsubscribeCore: 'x' } }),
    '/api/groups': () => ({ json: { groups: [] } }), '/api/subscriber-fields': () => ({ json: { fields: [], max: 10 } }), '/api/brand': () => ({ json: { brand: null } }),
    'POST /api/broadcasts': ({ body, csrf, business }) => save((fate) => {
      const g = guard(csrf, business); if (g) return g;
      if (fate === 'refused') return no(400, 'design_invalid');
      const owner = st.session!.who.tenant.id, clientKey = (body!['clientKey'] as string | undefined) ?? null;
      const had = clientKey === null ? undefined : [...rows.values()].find((r) => r.owner === owner && r.clientKey === clientKey);
      if (had) return { json: { ...view(had), repeated: true } };
      const { subject, bodyText, design, unfinished, subjectB } = body as unknown as Row;
      const r = make({ owner, clientKey, subject, bodyText: bodyText ?? '', design: design ?? null, unfinished: unfinished ?? null, subjectB: subjectB ?? null, contentVersion: 1 });
      put(r, 'page'); addRoutes(r.id);
      return { json: view(r) };
    }),
  };
  function addRoutes(id: string) {
    all[`GET /api/broadcasts/${id}/review`] = ({ business }) => {
      const g = guard(undefined, business, false); if (g) return g;
      const r = rows.get(id)!; if (r.owner !== st.session!.who.tenant.id) return no(404, 'not_found');
      if (api.reads === 'offline') throw new TypeError('network');
      st.seen.add(textOf(r)); return { json: view(r) };
    };
    all[`PATCH /api/broadcasts/${id}`] = patch(id);
    all[`POST /api/broadcasts/${id}/lint`] = lint;
    all[`DELETE /api/broadcasts/${id}/send-lock`] = ({ csrf, business }) => { const g = guard(csrf, business); if (g) return g; if (api.unlockRefused) return no(403, 'owner_only'); rows.get(id)!.locked = false; return { json: { ok: true } }; };
  }
  // The routes object is read at every request, so a draft made later is found.
  const all: Record<string, Handler> = routes;
  const api = {
    ...st, routes: all, rows, row, writes, wrong, waiting, reads: 'ok' as 'ok' | 'offline',
    /** Where the password lands, when not in this page's business. */
    landsIn: null as Person | null, removed: false, unlockRefused: false, log: [] as Call[],
    signIn(who: Person) { token += 1; st.session = { who, csrf: `csrf-${token}` }; },
    signOut() { st.session = null; },
    elsewhere(id: string, bodyText: string) { const r = rows.get(id)!; r.bodyText = bodyText; r.design = null; r.unfinished = null; r.contentVersion += 1; r.locked = false; put(r, 'elsewhere'); },
    /** These words are what the draft says, or what it said to somebody who has not saved since it was changed elsewhere. */
    says(text: string) { return [...rows.keys()].some((id) => { const w = writes.filter((x) => x.row === id); return w.slice(w.findLastIndex((x) => x.by === 'page' && !x.late)).some((x) => x.text === text); }); },
    /** The server has these words, or had them until somebody else changed the draft. Words typed back to exactly what somebody
     *  else's change made of the draft are there too, and need no save (seed 30920102). */
    has(text: string) { return api.says(text) || [...rows.keys()].some((id) => writes.filter((w) => w.row === id && w.by === 'page').at(-1)?.text === text); },
  };
  for (const k of ['session', 'held', 'fate', 'seen'] as const) Object.defineProperty(api, k, { get: () => st[k], set: (v) => { (st as Record<string, unknown>)[k] = v; } });
  addRoutes(row.id);
  api.log = installFetch(all, true);
  return api;
}
