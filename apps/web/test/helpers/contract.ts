/**
 * apps/web/test/helpers/contract.ts — DOM fixtures are checked against what the server really
 * answers (doc 24, gates 76/77; lesson "UI branches on an enum are tested with fixtures produced by
 * the real API").
 *
 * Two layers, because a type alone is what let `pausedReason: 'owner_inactive'` pass for a value the
 * DB CHECK forbade:
 *  1. SHAPE: every key and type of the responses that drive a branch (`/api/setup`, the broadcast
 *     list, report and review). Unknown keys are refused, so a field the server does not send cannot
 *     be invented in a mock.
 *  2. VALUES: the enums are read from the WRITER, not from the web type: the allowed `paused_reason`
 *     values are parsed out of the newest migration that defines the CHECK, and the DB's own rule
 *     `(status = 'paused') = (paused_reason IS NOT NULL)` is enforced on every fixture.
 *
 * `installFetch` (helpers/dom.tsx) runs `checkFixture` on every scripted answer, so a bad fixture
 * fails the test that uses it. `test/ft2-contract.test.ts` proves the check fails on bad input and
 * accepts a response recorded from the real API (`test/fixtures/recorded/`).
 */
import { readdirSync, readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { ASSISTANT_ERROR_CODES } from '../../../api/src/domain/assistant/errors.ts';

const MIGRATIONS = fileURLToPath(new URL('../../../../db/migrations/', import.meta.url));

/** The values the DB lets `broadcasts.paused_reason` hold, from the newest migration that sets the CHECK. */
export function serverPauseReasons(): string[] {
  const files = readdirSync(MIGRATIONS).filter((f) => f.endsWith('.sql')).sort().reverse();
  for (const f of files) {
    const sql = readFileSync(`${MIGRATIONS}${f}`, 'utf8');
    const at = sql.indexOf('ADD CONSTRAINT broadcasts_paused_reason_shape');
    if (at < 0) continue;
    const m = /paused_reason IS NULL OR paused_reason IN\s*\(([^)]*)\)/.exec(sql.slice(at));
    if (m) return [...m[1]!.matchAll(/'([a-z_]+)'/g)].map((x) => x[1]!);
  }
  throw new Error('contract: no broadcasts_paused_reason_shape CHECK found in db/migrations');
}

type Check = (v: unknown, at: string) => void;
const fail = (at: string, why: string): never => { throw new Error(`fixture does not match the API at ${at}: ${why}`); };

const str: Check = (v, at) => { if (typeof v !== 'string') fail(at, `expected string, got ${JSON.stringify(v)}`); };
const num: Check = (v, at) => { if (typeof v !== 'number') fail(at, `expected number, got ${JSON.stringify(v)}`); };
const bool: Check = (v, at) => { if (typeof v !== 'boolean') fail(at, `expected boolean, got ${JSON.stringify(v)}`); };
const nullable = (c: Check): Check => (v, at) => { if (v !== null) c(v, at); };
const oneOf = (allowed: readonly string[]): Check => (v, at) => {
  if (typeof v !== 'string' || !allowed.includes(v)) fail(at, `${JSON.stringify(v)} is not one of ${allowed.join(', ')}`);
};
const arr = (c: Check): Check => (v, at) => {
  if (!Array.isArray(v)) fail(at, 'expected an array');
  (v as unknown[]).forEach((x, i) => c(x, `${at}[${i}]`));
};
/** `required` keys must be present; any key not listed in `fields` is refused. */
const obj = (fields: Record<string, Check>, required: readonly string[]): Check => (v, at) => {
  if (typeof v !== 'object' || v === null || Array.isArray(v)) return fail(at, 'expected an object');
  const o = v as Record<string, unknown>;
  for (const k of required) if (!(k in o)) fail(`${at}.${k}`, 'missing');
  for (const [k, val] of Object.entries(o)) {
    const c = fields[k];
    if (!c) fail(`${at}.${k}`, 'the API does not send this key');
    else c(val, `${at}.${k}`);
  }
};

export const SETUP_STEPS = ['recipients', 'groups', 'template', 'test_email'];
const SETUP_MODES = ['assistant', 'manual'];
const SETUP_STATUS = ['done', 'in_progress', 'skipped', 'expired', 'not_started'];
const BROADCAST_STATUS = ['draft', 'scheduled', 'sending', 'paused', 'sent', 'cancelled', 'failed'];

const setupStep = obj({
  step: oneOf(SETUP_STEPS), status: oneOf(SETUP_STATUS), count: num, readyExpiresAt: nullable(str), expiredAt: nullable(str),
  savedCount: nullable(num), confirmedCount: nullable(num), latestName: nullable(str),
  activeSubscribers: nullable(num), openBatchId: nullable(str), confirmedTo: nullable(str),
  held: nullable(obj({ batchId: nullable(str), waitingForApproval: bool }, ['batchId', 'waitingForApproval'])),
  pendingTest: nullable(obj({ id: str, status: oneOf(['queued', 'sent']), sentTo: nullable(str) }, ['id', 'status', 'sentTo'])),
}, ['step', 'status', 'count', 'readyExpiresAt', 'expiredAt', 'savedCount', 'confirmedCount', 'latestName', 'activeSubscribers', 'openBatchId', 'held', 'pendingTest', 'confirmedTo']);

const setupBody: Check = (v, at) => {
  obj({
    steps: arr(setupStep), total: num, completedCount: num, complete: bool, nextStep: nullable(oneOf(SETUP_STEPS)), commitAvailable: bool,
    // Phase 4 (doc 20 section 5): optional, because the recorded fixture predates it. `mode` is effective, `lastMode` is what is stored.
    mode: oneOf(SETUP_MODES), lastMode: nullable(oneOf(SETUP_MODES)),
  }, ['steps', 'total', 'completedCount', 'complete', 'nextStep', 'commitAvailable'])(v, at);
  // The server derives these three from the rows (state.ts `deriveSetupState`): a fixture must agree.
  const s = v as { steps: { step: string; status: string }[]; completedCount: number; complete: boolean; nextStep: string | null; total: number };
  const finished = s.steps.filter((x) => x.status === 'done' || x.status === 'skipped');
  const next = s.steps.find((x) => x.status !== 'done' && x.status !== 'skipped');
  if (s.total !== s.steps.length) fail(`${at}.total`, 'is not the number of steps');
  if (s.completedCount !== finished.length) fail(`${at}.completedCount`, `should be ${finished.length}`);
  if (s.complete !== (finished.length === s.steps.length)) fail(`${at}.complete`, 'disagrees with the rows');
  if ((s.nextStep ?? null) !== (next?.step ?? null)) fail(`${at}.nextStep`, `should be ${next?.step ?? 'null'}`);
};

const pausedRule = (at: string, o: Record<string, unknown>): void => {
  const reasons = serverPauseReasons();
  const paused = o['status'] === 'paused';
  const reason = o['pausedReason'];
  // The DB CHECK: (status = 'paused') = (paused_reason IS NOT NULL). A fixture may OMIT the key (the
  // server always sends it, but a screen that does not read it need not mock it) but never contradict it.
  if (!('pausedReason' in o)) { if (paused) fail(`${at}.pausedReason`, 'a paused broadcast always carries its reason'); return; }
  if (paused && (reason === null || reason === undefined)) fail(`${at}.pausedReason`, 'status paused with no reason: the DB forbids it');
  if (!paused && reason !== null && reason !== undefined) fail(`${at}.pausedReason`, 'a reason on a broadcast that is not paused: the DB forbids it');
  if (reason !== null && !reasons.includes(reason as string)) fail(`${at}.pausedReason`, `${JSON.stringify(reason)} is not a value the server writes (${reasons.join(', ')})`);
};

const outcomes = obj(
  Object.fromEntries(['materialized', 'queued', 'sent', 'delivered', 'bounced', 'complained', 'skipped', 'noLongerActive'].map((k) => [k, num])),
  ['materialized', 'queued', 'sent', 'delivered', 'bounced', 'complained', 'skipped', 'noLongerActive']);
const paced = obj({ sent: num, total: num, nextWindowAt: nullable(str), estimatedCompletionAt: nullable(str), waitingOnLimit: bool }, ['sent', 'total']);

const summaryFields: Record<string, Check> = {
  id: str, subject: str, status: oneOf(BROADCAST_STATUS), createdAt: str, startedAt: nullable(str), completedAt: nullable(str),
  scheduledAt: nullable(str), recipientCount: num, pausedReason: nullable(str), lintStatus: oneOf(['unchecked', 'warn', 'pass']),
  outcomes, paced, resumable: bool, alreadyReceived: num, remaining: num, aiAssisted: bool,
  heldUntil: nullable(str), automationId: nullable(str),
};
// The report adds the body and more; only what the screens read is listed, and the rest is allowed.
const loose: Check = () => undefined;

const broadcastSummary: Check = (v, at) => {
  obj(summaryFields, ['id', 'status', 'resumable', 'alreadyReceived', 'remaining'])(v, at);
  pausedRule(at, v as Record<string, unknown>);
};
const TABS_ = ['sent', 'drafts', 'outbox', 'archive'];
const perTab = obj({ sent: num, drafts: num, outbox: num, archive: num }, TABS_);
const stepState = obj({ done: bool, missing: nullable(str) }, ['done', 'missing']);
const campaignOnly = {
  tab: oneOf(TABS_), internalName: nullable(str), folderId: nullable(str), designed: bool, snippet: nullable(str), contentVersion: num,
  editedAt: str, cancelledAt: nullable(str), archivedAt: nullable(str), underReview: bool, readyAt: nullable(str), returnedAt: nullable(str),
  audience: obj({ kind: nullable(oneOf(['all', 'group'])), groupId: nullable(str), groupName: nullable(str), groupGone: bool }, ['kind', 'groupId', 'groupName', 'groupGone']),
  steps: nullable(obj({ content: stepState, audience: stepState, send: obj({ ready: bool, warnings: num }, ['ready', 'warnings']) }, ['content', 'audience', 'send'])),
  results: nullable(obj({ sent: num, bounced: num, complained: num, unsubscribed: num, fileRequests: num }, ['sent', 'bounced', 'complained', 'unsubscribed', 'fileRequests'])),
};
/** `GET /api/campaigns`. The API's own test runs this on real answers, so it cannot drift from the server. */
const campaignPage: Check = (v, at) => {
  const row: Check = (r, where) => { obj({ ...summaryFields, ...campaignOnly }, ['id', 'subject', 'status', ...Object.keys(campaignOnly)])(r, where); pausedRule(where, r as Record<string, unknown>); };
  obj({ rows: arr(row), nextCursor: nullable(str), counts: perTab, matching: perTab, paused: num, folders: arr(obj({ id: str, name: str, campaigns: num }, ['id', 'name', 'campaigns'])) },
    ['rows', 'nextCursor', 'counts', 'matching', 'paused', 'folders'])(v, at);
};
const broadcastReport: Check = (v, at) => {
  if (typeof v !== 'object' || v === null) return fail(at, 'expected an object');
  const o = v as Record<string, unknown>;
  const summary = Object.fromEntries(Object.entries(o).filter(([k]) => k in summaryFields));
  obj(summaryFields, ['id', 'status', 'resumable', 'alreadyReceived', 'remaining'])(summary, at);
  pausedRule(at, o);
};
const broadcastReview: Check = (v, at) => {
  if (typeof v !== 'object' || v === null) return fail(at, 'expected an object');
  const o = v as Record<string, unknown>;
  oneOf(BROADCAST_STATUS)(o['status'], `${at}.status`);
  for (const [k, c] of [['resumable', bool], ['alreadyReceived', num], ['remaining', num]] as const) {
    if (!(k in o)) fail(`${at}.${k}`, 'missing: the server sends it on every review');
    c(o[k], `${at}.${k}`);
  }
  pausedRule(at, o);
};
void loose;

// ---- the assistant (FT-2 Phase 5): shapes of apps/api/src/http/routes/assistant.ts and domain/assistant/service.ts ----
/** The `assistant_effect` values, read from the migration that creates the enum (the writer), not from the web type. */
export function serverAssistantEffects(): string[] {
  const sql = readFileSync(`${MIGRATIONS}0341_assistant_tables.sql`, 'utf8');
  const m = /CREATE TYPE assistant_effect AS ENUM \(([^)]*)\)/.exec(sql);
  if (!m) throw new Error('contract: assistant_effect enum not found in 0341');
  return [...m[1]!.matchAll(/'([a-z_]+)'/g)].map((x) => x[1]!);
}
const turnEvent = obj({
  seq: num, kind: oneOf(['effect', 'card', 'notice', 'error']), effect: nullable(oneOf(serverAssistantEffects())),
  refId: nullable(str), cardKind: nullable(str), code: nullable(oneOf(ASSISTANT_ERROR_CODES)),
}, ['seq', 'kind', 'effect', 'refId', 'cardKind', 'code']);
const turnBody = obj({
  id: str, status: oneOf(['running', 'completed', 'failed', 'cancelled']), code: nullable(oneOf(ASSISTANT_ERROR_CODES)),
  reply: nullable(str), events: arr(turnEvent),
}, ['id', 'status', 'code', 'reply', 'events']);
const convMessage: Check = (v, at) => {
  const role = (v as { role?: unknown } | null)?.role;
  if (role === 'owner') {
    const o = v as Record<string, unknown>;
    if (o['diverted'] === true) obj({ seq: num, role: str, text: str, diverted: bool, removedLines: num }, ['seq', 'role', 'text', 'diverted', 'removedLines'])(v, at);
    else obj({ seq: num, role: str, text: str }, ['seq', 'role', 'text'])(v, at);
  } else if (role === 'assistant') obj({ seq: num, role: str, text: str }, ['seq', 'role', 'text'])(v, at);
  else if (role === 'card') obj({ seq: num, role: str, kind: str, id: nullable(str) }, ['seq', 'role', 'kind', 'id'])(v, at);
  else if (role === 'notice') obj({ seq: num, role: str, effects: arr(obj({ effect: oneOf(serverAssistantEffects()), ref_id: nullable(str) }, ['effect', 'ref_id'])) }, ['seq', 'role', 'effects'])(v, at);
  else fail(at, `unknown role ${JSON.stringify(role)}`);
};

const settingsView = obj({
  tenant: obj({ id: str, slug: str, displayName: str, ownerEmail: str, consentMode: oneOf(['double_opt_in', 'single_opt_in']), unknownRequesterPolicy: oneOf(['confirm', 'allow']) }, ['id', 'slug', 'displayName', 'ownerEmail', 'consentMode']),
  settings: (v, at) => {
    const text = ['senderIdentityLine', 'unsubscribeIntro', 'website', 'address', 'phone', 'contactPerson', 'timezone'];
    const switches = ['commercialLabel', 'digestEnabled', 'notifyDone', 'notifyNewSubscribers', 'notifyImport', 'notifyTrouble', 'askReason'];
    const fields: Record<string, Check> = { welcomeText: nullable(str), digestHourLocal: num, ...Object.fromEntries(text.map((k) => [k, str])), ...Object.fromEntries(switches.map((k) => [k, bool])) };
    obj(fields, Object.keys(fields))(v, at);
  },
  consentModeEditable: bool, unsubscribeCore: str, addresses: arr(obj({ kind: oneOf(['subscribe', 'bare']), address: str }, ['kind', 'address'])),
  pendingReplyTo: nullable(obj({ proposed: str, expiresAt: str }, ['proposed', 'expiresAt'])),
}, ['tenant', 'settings', 'consentModeEditable', 'unsubscribeCore', 'addresses', 'pendingReplyTo']);
const member = obj({ userId: str, email: str, displayName: str, role: oneOf(['owner', 'member', 'viewer', 'bookkeeper']), areas: nullable(arr(oneOf(['campaigns', 'automations', 'subscribers', 'files', 'reports']))), joinedAt: str, you: bool }, ['userId', 'email', 'displayName', 'role', 'areas', 'joinedAt', 'you']);
const invite = obj({ id: str, email: str, role: oneOf(['owner', 'member', 'viewer', 'bookkeeper']), areas: nullable(arr(oneOf(['campaigns', 'automations', 'subscribers', 'files', 'reports']))), invitedBy: nullable(str), lastSentAt: str, expiresAt: str, expired: bool }, ['id', 'email', 'role', 'areas', 'invitedBy', 'lastSentAt', 'expiresAt', 'expired']);

type Rule = { test: RegExp; method: string; check: Check };
const RULES: Rule[] = [
  { test: /^\/api\/settings$/, method: '*', check: settingsView },
  { test: /^\/api\/team$/, method: 'GET', check: obj({ members: arr(member), invites: arr(invite), ownerAddress: str }, ['members', 'invites', 'ownerAddress']) },
  { test: /^\/api\/setup(\/mode|\/[a-z_]+\/(skip|unskip))?$/, method: '*', check: (v, at) => obj({ setup: setupBody }, ['setup'])(v, at) },
  { test: /^\/api\/assistant\/config$/, method: 'GET', check: obj({ available: bool, ownerEnabled: bool, providerRetention: loose, messageMaxChars: nullable(num) }, ['available', 'ownerEnabled', 'providerRetention']) },
  { test: /^\/api\/assistant\/conversation$/, method: 'GET', check: obj({ messages: arr(convMessage), runningTurnId: nullable(str) }, ['messages', 'runningTurnId']) },
  { test: /^\/api\/assistant\/messages$/, method: 'POST', check: obj({ turnId: str, diverted: bool }, ['turnId', 'diverted']) },
  { test: /^\/api\/assistant\/turns\/[^/]+$/, method: 'GET', check: turnBody },
  { test: /^\/api\/assistant\/turns\/[^/]+\/cancel$/, method: 'POST', check: obj({ cancelRequested: bool }, ['cancelRequested']) },
  { test: /^\/api\/campaigns$/, method: 'GET', check: campaignPage },
  { test: /^\/api\/broadcasts$/, method: 'GET', check: (v, at) => obj({ rows: arr(broadcastSummary), nextCursor: loose, total: loose }, ['rows'])(v, at) },
  { test: /^\/api\/broadcasts\/[^/]+\/review$/, method: 'GET', check: broadcastReview },
  { test: /^\/api\/broadcasts\/[^/]+$/, method: 'GET', check: broadcastReport },
];

/** Called by `installFetch` on every scripted answer. A path with no rule is not checked. */
export function checkFixture(method: string, path: string, json: unknown): void {
  const rule = RULES.find((r) => (r.method === '*' || r.method === method) && r.test.test(path));
  if (!rule) return;
  rule.check(json, `${method} ${path}`);
}

// ---------------------------------------------------------------------------------------------
// Builders: complete, valid answers, so a test overrides only what it is about.
// ---------------------------------------------------------------------------------------------

/** `GET /api/settings`, complete. `over` replaces fields of `settings`. */
export function settingsFixture(over: Record<string, unknown> = {}, outer: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    tenant: { id: 't1', slug: 'shop', displayName: 'חנות', ownerEmail: 'o@example.com', consentMode: 'double_opt_in', unknownRequesterPolicy: 'confirm' },
    settings: {
      senderIdentityLine: 'חנות', commercialLabel: true, unsubscribeIntro: '', welcomeText: null, digestEnabled: true, digestHourLocal: 8,
      website: '', address: '', phone: '', contactPerson: '', timezone: 'Asia/Jerusalem',
      notifyDone: true, notifyNewSubscribers: false, notifyImport: true, notifyTrouble: true, askReason: false, ...over,
    },
    consentModeEditable: false, unsubscribeCore: '', addresses: [], pendingReplyTo: null, ...outer,
  };
}

export function broadcastSummaryFixture(over: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    id: 'b1', subject: 'נושא', status: 'draft', createdAt: '2026-12-01T10:00:00Z', startedAt: null, completedAt: null,
    scheduledAt: null, recipientCount: 0, pausedReason: null, resumable: false, alreadyReceived: 0, remaining: 0, lintStatus: 'pass',
    outcomes: { materialized: 0, queued: 0, sent: 0, delivered: 0, bounced: 0, complained: 0, skipped: 0, noLongerActive: 0 },
    paced: { sent: 0, total: 0, nextWindowAt: null, estimatedCompletionAt: null, waitingOnLimit: false },
    ...over,
  };
}

/** A row of the campaigns list, from the same summary the rest of the screens use. `tab` follows from the status unless given. */
export function campaignFixture(over: Record<string, unknown>): Record<string, unknown> {
  const base = broadcastSummaryFixture({}); const status = String(over['status'] ?? base['status']);
  const tab = status === 'draft' ? 'drafts' : ['scheduled', 'sending', 'paused'].includes(status) ? 'outbox' : over['archivedAt'] ? 'archive' : 'sent';
  return {
    ...base, tab, internalName: null, folderId: null, designed: false, snippet: 'text', contentVersion: 1, editedAt: '2026-12-01T10:00:00Z',
    cancelledAt: null, archivedAt: null, underReview: false, readyAt: null, returnedAt: null, audience: { kind: 'all', groupId: null, groupName: null, groupGone: false },
    steps: status === 'draft' ? { content: { done: true, missing: null }, audience: { done: true, missing: null }, send: { ready: true, warnings: 0 } } : null,
    results: tab === 'sent' ? { sent: 0, bounced: 0, complained: 0, unsubscribed: 0, fileRequests: 0 } : null, ...over,
  };
}
/** What the server answers for a set of rows: the tab asked for in the address, and the counts of all of them. */
export function campaignPageFixture(rows: Record<string, unknown>[], path: string, over: Record<string, unknown> = {}): Record<string, unknown> {
  const tab = new URLSearchParams(path.split('?')[1] ?? '').get('tab') ?? 'sent';
  const counts = Object.fromEntries(TABS_.map((t) => [t, rows.filter((r) => r['tab'] === t).length]));
  return { rows: rows.filter((r) => r['tab'] === tab), nextCursor: null, counts, matching: counts, paused: rows.filter((r) => r['status'] === 'paused').length, folders: [], ...over };
}
