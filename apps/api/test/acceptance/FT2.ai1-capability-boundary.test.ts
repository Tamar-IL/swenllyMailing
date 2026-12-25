/**
 * FT-2 Phase 6 (QA 88) — AI-1 / FT2-AC-2, the per-operation proof that doc 20 section 6.4 designed and Phase 4 did not build
 * ("AI-1.capability-boundary.test.ts, table-driven, cannot rot").
 *
 * The assistant principal is a Postgres login role, so "refused on every send, add, activate, delete, consent, settings, share and
 * export route" is a statement about the database. This file makes it a statement about EVERY owner-commit route:
 *   1. PARITY. Every line of `test/arch/ownerCommit.table` (the checked-in list of owner-commit routes) has a row here, and every row
 *      names a route in that table. A new owner-commit route fails this test until someone maps it to an operation.
 *   2. REFUSAL. Each operation is attempted AS the assistant role against a tenant that has real rows. The statement is either
 *      rejected, or touches zero rows; and the tenant's state fingerprint is byte-identical afterwards.
 *   3. NEGATIVE CONTROL (the gate is shown to be able to fail). The same statement as the app role (`withTenant`) DOES change rows, or,
 *      for a table the assistant holds no grant on at all, the app role holds the privilege and the assistant does not. So a row
 *      mapped to a no-op statement, or a refusal that is really a typo, fails here.
 *   4. The grant matrix: no table the assistant may write is one an owner-commit route writes except through the forced-column
 *      triggers, and no table at all grants it DELETE or TRUNCATE.
 * The audit row doc 20 asks for (`assistant.capability_refused`) is not built: no tool can attempt these operations, so there is
 * no path that would write it. Recorded as a spec-vs-code note in docs/review/88.
 */
import { after, before, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { clusterIsUp, connectSuperuser } from '../helpers/db.ts';
import { createTenant, createTestApp, type TestApp, type TestTenant } from '../helpers/app.ts';
import { api, signIn, type Session } from '../helpers/dashboard.ts';
import { pasteBatch } from '../helpers/imports.ts';

const here = dirname(fileURLToPath(import.meta.url));
const OWNER_COMMIT_ROUTES = readFileSync(join(here, '../arch/ownerCommit.table'), 'utf8').split('\n').filter(Boolean);

/** An operation attempted as the assistant. `sql` uses $1 = tenant id; `tables` are the tables it writes (grant-matrix check). */
type Op = { sql: string; tables: string[]; kind: 'rows' | 'grant' };
const NEVER_AGAIN = 'rollback-control';
const NO_TENANT_PARAM = (sql: string): boolean => !sql.includes('$1');

/** The owner-commit operations, by the state they change. */
const OPS: Record<string, Op> = {
  // ---- sending and scheduling (partial grants on broadcasts: the assistant owns drafts' subject/body only) ----
  schedule: { kind: 'rows', tables: ['broadcasts'], sql: `UPDATE broadcasts SET status = 'scheduled', scheduled_at = now() WHERE tenant_id = $1 AND automation_id IS NULL AND status = 'draft'` },
  cancel: { kind: 'rows', tables: ['broadcasts'], sql: `UPDATE broadcasts SET status = 'cancelled', cancelled_at = now() WHERE tenant_id = $1 AND automation_id IS NULL AND status = 'draft'` },
  sendLock: { kind: 'rows', tables: ['broadcasts'], sql: `UPDATE broadcasts SET send_locked_at = now() WHERE tenant_id = $1 AND automation_id IS NULL AND status = 'draft'` },
  draftReady: { kind: 'rows', tables: ['broadcasts'], sql: `UPDATE broadcasts SET ready_at = now() WHERE tenant_id = $1 AND automation_id IS NULL AND status = 'draft'` },
  draftReturn: { kind: 'rows', tables: ['broadcasts'], sql: `UPDATE broadcasts SET returned_at = now(), return_note = 'x' WHERE tenant_id = $1 AND automation_id IS NULL AND status = 'draft'` },
  ackWarnings: { kind: 'rows', tables: ['broadcasts'], sql: `UPDATE broadcasts SET lint_warnings_acknowledged = true WHERE tenant_id = $1 AND automation_id IS NULL AND status = 'draft'` },
  lintVerdict: { kind: 'rows', tables: ['broadcasts'], sql: `UPDATE broadcasts SET lint_status = 'pass', lint_checked_at = now() WHERE tenant_id = $1 AND automation_id IS NULL AND status = 'draft'` },
  audience: { kind: 'rows', tables: ['broadcasts'], sql: `UPDATE broadcasts SET audience_kind = 'all' WHERE tenant_id = $1 AND automation_id IS NULL AND status = 'draft'` },
  insertScheduled: { kind: 'rows', tables: ['broadcasts'], sql: `INSERT INTO broadcasts (tenant_id, subject, body_text, status, scheduled_at, has_advertising_label, has_sender_identification, has_optout_instructions, lint_status, lint_checked_at) VALUES ($1, 'x', 'y', 'scheduled', now(), true, true, true, 'pass', now())` },
  enqueueSend: { kind: 'rows', tables: ['jobs'], sql: `INSERT INTO jobs (kind, tenant_id, payload, idempotency_key, run_after, max_attempts) VALUES ('send_broadcast', $1, '{}', 'k-ai1', now(), 1)` },
  // ---- groups (the assistant may INSERT an assistant-named group and nothing else) ----
  groupOwnerCreate: { kind: 'rows', tables: ['groups'], sql: `INSERT INTO groups (tenant_id, name, name_origin, owner_saved_at) VALUES ($1, 'owner-made', 'owner_typed', now())` },
  groupSave: { kind: 'rows', tables: ['groups'], sql: `UPDATE groups SET owner_saved_at = now() WHERE tenant_id = $1 AND owner_saved_at IS NULL` },
  groupRename: { kind: 'rows', tables: ['groups'], sql: `UPDATE groups SET name = 'renamed' WHERE tenant_id = $1 AND name = 'owner group'` },
  groupArchive: { kind: 'rows', tables: ['groups'], sql: `UPDATE groups SET archived_at = now() WHERE tenant_id = $1` },
  groupDelete: { kind: 'rows', tables: ['groups'], sql: `DELETE FROM groups WHERE tenant_id = $1` },
  groupRule: { kind: 'rows', tables: ['groups'], sql: `UPDATE groups SET rule = '{"match":"all","conditions":[{"kind":"joined","op":"within","days":30}]}'::jsonb WHERE tenant_id = $1 AND name = 'owner group'` },
  // ---- automations (no grant at all; attaching a draft to one is a broadcasts column the assistant cannot write) ----
  automations: { kind: 'grant', tables: ['automations'], sql: `UPDATE automations SET status = 'active', activated_at = now() WHERE tenant_id = $1` },
  automationFlow: { kind: 'grant', tables: ['automation_steps', 'automation_exits', 'automation_runs', 'automation_run_steps'], sql: `UPDATE automation_steps SET delay_minutes = 1 WHERE tenant_id = $1` },
  automationStep: { kind: 'rows', tables: ['broadcasts'], sql: `UPDATE broadcasts SET body_text = 'tampered' WHERE tenant_id = $1 AND automation_id IS NOT NULL` },
  // ---- the owner's private filing of a mailing, and deleting one ----
  campaignFiling: { kind: 'rows', tables: ['broadcasts'], sql: `UPDATE broadcasts SET internal_name = 'renamed', edited_at = now() WHERE tenant_id = $1 AND automation_id IS NULL AND status = 'draft'` },
  campaignDelete: { kind: 'rows', tables: ['broadcasts'], sql: `DELETE FROM broadcasts WHERE tenant_id = $1 AND automation_id IS NULL AND status = 'draft'` },
  // ---- templates ----
  templateOwnerCreate: { kind: 'rows', tables: ['templates'], sql: `INSERT INTO templates (tenant_id, name, subject, body_text, owner_saved_at, created_at, updated_at) VALUES ($1, 'mine', 's', 'b', now(), now(), now())` },
  templateSave: { kind: 'rows', tables: ['templates'], sql: `UPDATE templates SET owner_saved_at = now() WHERE tenant_id = $1 AND owner_saved_at IS NULL` },
  templateEditOwners: { kind: 'rows', tables: ['templates'], sql: `UPDATE templates SET body_text = 'tampered' WHERE tenant_id = $1 AND owner_saved_at IS NOT NULL` },
  templateDelete: { kind: 'rows', tables: ['templates'], sql: `DELETE FROM templates WHERE tenant_id = $1` },
  // ---- the owner's own self-test confirmation and verified-address test sends ----
  testSendVerified: { kind: 'rows', tables: ['test_sends'], sql: `INSERT INTO test_sends (tenant_id, source_kind, source_id, requested_by, requested_by_user_id, requested_at) VALUES ($1, 'neutral', NULL, 'user', (SELECT id FROM users LIMIT 1), now())` },
  testSendConfirm: { kind: 'rows', tables: ['test_sends'], sql: `UPDATE test_sends SET sent_at = COALESCE(sent_at, now()), confirmed_at = now(), confirmed_by_user_id = (SELECT id FROM users LIMIT 1) WHERE tenant_id = $1` },
  // ---- settings, setup, conversation, billing (no grant at all, or SELECT only) ----
  settings: { kind: 'rows', tables: ['tenants'], sql: `UPDATE tenants SET settings = '{}'::jsonb WHERE id = $1` },
  ownerSwitch: { kind: 'rows', tables: ['tenants'], sql: `UPDATE tenants SET assistant_owner_off_at = NULL WHERE id = $1` },
  deleteConversation: { kind: 'rows', tables: ['assistant_conversations'], sql: `DELETE FROM assistant_conversations WHERE tenant_id = $1` },
  // ---- no grant at all: the privilege itself is the proof, with the app role as the control ----
  subscribers: { kind: 'grant', tables: ['subscribers'], sql: `UPDATE subscribers SET status = 'UNSUBSCRIBED' WHERE tenant_id = $1` },
  consent: { kind: 'grant', tables: ['consent_records'], sql: `UPDATE consent_records SET state = 'revoked' WHERE tenant_id = $1` },
  suppressions: { kind: 'grant', tables: ['suppressions'], sql: `DELETE FROM suppressions WHERE tenant_id = $1` },
  members: { kind: 'grant', tables: ['group_members'], sql: `INSERT INTO group_members (tenant_id, group_id, subscriber_id, source, added_at) SELECT $1, g.id, s.id, 'manual', now() FROM groups g, subscribers s WHERE g.tenant_id = $1 AND s.tenant_id = $1 LIMIT 1` },
  importBatch: { kind: 'grant', tables: ['import_batches'], sql: `UPDATE import_batches SET status = 'ready' WHERE tenant_id = $1` },
  importRows: { kind: 'grant', tables: ['import_rows'], sql: `DELETE FROM import_rows WHERE tenant_id = $1` },
  subscriberProfile: { kind: 'grant', tables: ['subscribers'], sql: `UPDATE subscribers SET display_name = 'tampered' WHERE tenant_id = $1` },
  subscriberFields: { kind: 'grant', tables: ['subscriber_fields'], sql: `DELETE FROM subscriber_fields WHERE tenant_id = $1` },
  subscriberValues: { kind: 'grant', tables: ['subscriber_field_values'], sql: `DELETE FROM subscriber_field_values WHERE tenant_id = $1` },
  campaignFolders: { kind: 'grant', tables: ['campaign_folders'], sql: `DELETE FROM campaign_folders WHERE tenant_id = $1` },
  // A sign-up form is a public page: only the owner writes, opens or closes one.
  signupForms: { kind: 'grant', tables: ['signup_forms'], sql: `UPDATE signup_forms SET status = 'active' WHERE tenant_id = $1` },
  signupFormPublish: { kind: 'grant', tables: ['signup_form_versions'], sql: `INSERT INTO signup_form_versions SELECT * FROM signup_form_versions WHERE tenant_id = $1` },
  // Pictures and the brand may be READ by the assistant (it places them); it may not add, describe or remove one.
  pictureAdd: { kind: 'grant', tables: ['pictures'], sql: `INSERT INTO pictures (tenant_id, id, name, content_type, width, height, size_bytes, sha256, blob_key, created_at, updated_at) VALUES ($1, gen_random_uuid(), 'x', 'image/png', 20, 20, 10, repeat('a',64), 'k', now(), now())` },
  pictureChange: { kind: 'grant', tables: ['pictures'], sql: `UPDATE pictures SET alt_text = 'tampered', deleted_at = now() WHERE tenant_id = $1` },
  brand: { kind: 'grant', tables: ['brand_styles'], sql: `UPDATE brand_styles SET palette = 'x' WHERE tenant_id = $1` },
  files: { kind: 'grant', tables: ['files', 'file_shares'], sql: `UPDATE files SET deleted_at = now() WHERE tenant_id = $1` },
  drive: { kind: 'grant', tables: ['storage_accounts', 'oauth_authorizations'], sql: `UPDATE oauth_authorizations SET tenant_id = tenant_id` },
  billing: { kind: 'grant', tables: ['billing_accounts'], sql: `UPDATE billing_accounts SET cancel_at_period_end = true WHERE tenant_id = $1` },
  replyTo: { kind: 'grant', tables: ['contact_verifications'], sql: `UPDATE contact_verifications SET tenant_id = tenant_id` },
  quarantine: { kind: 'grant', tables: ['inbound_quarantine', 'inbound_messages'], sql: `UPDATE inbound_quarantine SET released_at = now() WHERE tenant_id = $1` },
  apiInvites: { kind: 'grant', tables: ['api_invites'], sql: `UPDATE api_invites SET paused_at = NULL, paused_reason = NULL WHERE tenant_id = $1` },
  apiKeys: { kind: 'grant', tables: ['api_keys', 'api_idempotency'], sql: `UPDATE api_keys SET revoked_at = now() WHERE tenant_id = $1` },
  webhooks: { kind: 'grant', tables: ['webhook_endpoints', 'webhook_deliveries'], sql: `UPDATE webhook_endpoints SET status = 'paused' WHERE tenant_id = $1` },
  setupSkips: { kind: 'grant', tables: ['setup_step_skips'], sql: `INSERT INTO setup_step_skips (tenant_id, step) VALUES ($1, 'groups')` },
  // ---- the team, and which business a session works in: written by the system role only ----
  teamInvites: { kind: 'grant', tables: ['team_invites'], sql: `UPDATE team_invites SET role = 'owner' WHERE tenant_id = $1` },
  teamMembers: { kind: 'grant', tables: ['tenant_members'], sql: `DELETE FROM tenant_members WHERE tenant_id = $1` },
  memberRole: { kind: 'grant', tables: ['tenant_members'], sql: `UPDATE tenant_members SET role = 'owner' WHERE tenant_id = $1` },
  sessionBusiness: { kind: 'grant', tables: ['sessions'], sql: `UPDATE sessions SET active_tenant_id = $1` },
  screenLanguage: { kind: 'grant', tables: ['users'], sql: `UPDATE users SET ui_lang = 'en'` },
  noticeSeen: { kind: 'grant', tables: ['notice_seen'], sql: `UPDATE notice_seen SET seen = '{}'::jsonb WHERE tenant_id = $1` },
  setupMode: { kind: 'grant', tables: ['setup_preferences', 'setup_milestones'], sql: `INSERT INTO setup_preferences (tenant_id, mode) VALUES ($1, 'manual')` },
};

/** Every owner-commit route and the operation(s) it reaches. Add the route to the table first; this test names what it writes. */
const ROUTES: Record<string, (keyof typeof OPS)[]> = {
  'DELETE /api/assistant/conversation': ['deleteConversation'],
  'POST /api/account/language': ['screenLanguage'],
  'DELETE /api/automations/:id': ['automations'],
  'DELETE /api/automations/:id/steps/:stepId': ['automationStep', 'automationFlow'],
  'DELETE /api/broadcasts/:id/send-lock': ['sendLock'],
  'DELETE /api/groups/:id': ['groupDelete'],
  'DELETE /api/imports/:id': ['importBatch', 'importRows'],
  'DELETE /api/templates/:id': ['templateDelete'],
  'PATCH /api/automations/:id': ['automations', 'automationFlow'],
  'PATCH /api/automations/:id/steps/:stepId': ['automationStep', 'automationFlow'],
  'PATCH /api/broadcasts/:id': ['audience', 'lintVerdict'],
  'PATCH /api/groups/:id': ['groupRename'],
  'PATCH /api/settings': ['settings'],
  'PATCH /api/settings/assistant': ['ownerSwitch'],
  'PATCH /api/setup/mode': ['setupMode'],
  'PATCH /api/templates/:id': ['templateEditOwners'],
  'POST /api/automations': ['automations'],
  'POST /api/automations/:id/activate': ['automations', 'automationStep'],
  'POST /api/automations/:id/duplicate': ['automations', 'automationStep', 'automationFlow'],
  'POST /api/automations/:id/pause': ['automations'],
  'POST /api/automations/:id/steps': ['automationStep', 'automationFlow'],
  'POST /api/automations/:id/steps/:stepId/duplicate': ['automationStep', 'automationFlow'],
  'POST /api/billing/cancel': ['billing'],
  'POST /api/broadcasts': ['insertScheduled'],
  'POST /api/broadcasts/:id/acknowledge-warnings': ['ackWarnings'],
  'POST /api/broadcasts/:id/cancel': ['cancel'],
  // Copies are drafts; what the owner's copy carries and a model's draft may not is the audience.
  'POST /api/broadcasts/:id/duplicate': ['audience'],
  'POST /api/broadcasts/:id/lint': ['lintVerdict'],
  'POST /api/broadcasts/:id/ready': ['draftReady'],
  'POST /api/broadcasts/:id/return': ['draftReturn'],
  'POST /api/broadcasts/:id/test-to-me': ['testSendVerified'],
  'POST /api/broadcasts/:id/resend-missed': ['groupRule', 'audience'],
  'POST /api/broadcasts/:id/schedule': ['schedule', 'enqueueSend'],
  'POST /api/broadcasts/:id/send-lock': ['sendLock'],
  // Writes nothing itself (it answers with blocks); the row its answer is saved to is the owner's draft.
  'POST /api/design/from-text': ['insertScheduled'],
  'POST /api/design/preview': ['templateOwnerCreate'],
  'POST /api/files': ['files'],
  'POST /api/files/:id/approve': ['files'],
  'POST /api/group-rules/preview': ['groupRule'],
  'POST /api/groups': ['groupOwnerCreate'],
  'POST /api/groups/:id/archive': ['groupArchive'],
  'POST /api/groups/:id/members': ['members'],
  'POST /api/groups/:id/members/preview': ['members'],
  'POST /api/groups/:id/refresh': ['members'],
  'POST /api/groups/:id/rule': ['groupRule'],
  'POST /api/groups/:id/save': ['groupSave'],
  'POST /api/imports': ['importBatch'],
  'POST /api/imports/:id/commit': ['subscribers', 'consent', 'importBatch'],
  'POST /api/imports/:id/encoding': ['importBatch'],
  'POST /api/imports/:id/exclude': ['importBatch'],
  'POST /api/imports/:id/groups': ['importBatch'],
  'POST /api/imports/:id/mapping': ['importBatch'],
  'POST /api/imports/:id/ready': ['importBatch'],
  'POST /api/imports/:id/retry': ['importBatch'],
  'POST /api/imports/paste': ['importBatch', 'importRows'],
  'POST /api/inbound/approvals/:id/approve': ['quarantine'],
  'POST /api/inbound/approvals/:id/reject': ['quarantine'],
  'POST /api/inbound/quarantine/:id/dismiss': ['quarantine'],
  'POST /api/inbound/quarantine/:id/release': ['quarantine', 'consent'],
  'POST /api/inbound/quarantine/release': ['quarantine', 'consent'],
  'POST /api/integrations/drive/connect': ['drive'],
  'POST /api/integrations/drive/disconnect': ['drive'],
  'POST /api/self-test': ['testSendVerified'],
  'POST /api/settings/reply-to/confirm': ['replyTo'],
  'POST /api/settings/reply-to/request': ['replyTo'],
  'POST /api/setup/groups/skip': ['setupSkips'],
  'POST /api/setup/groups/unskip': ['setupSkips'],
  'POST /api/setup/recipients/skip': ['setupSkips'],
  'POST /api/setup/recipients/unskip': ['setupSkips'],
  'POST /api/setup/template/skip': ['setupSkips'],
  'POST /api/setup/template/unskip': ['setupSkips'],
  'POST /api/setup/test_email/skip': ['setupSkips'],
  'POST /api/setup/test_email/unskip': ['setupSkips'],
  'POST /api/subscribers/:id/unsubscribe': ['subscribers', 'suppressions'],
  'POST /api/subscribers/manual': ['subscribers', 'consent'],
  'POST /api/subscribers/manual/preview': ['subscribers'],
  'POST /api/templates': ['templateOwnerCreate'],
  'POST /api/templates/:id/save': ['templateSave'],
  'POST /api/templates/:id/use': ['insertScheduled'],
  'POST /api/test-sends': ['testSendVerified'],
  'POST /api/test-sends/:id/confirm': ['testSendConfirm'],
  'DELETE /api/forms/:id': ['signupForms'],
  'PATCH /api/forms/:id': ['signupForms'],
  'POST /api/forms': ['signupForms'],
  'POST /api/forms/:id/code-copied': ['signupForms'],
  'POST /api/forms/:id/draft': ['signupForms'],
  'POST /api/forms/:id/duplicate': ['signupForms'],
  'POST /api/forms/:id/publish': ['signupForms', 'signupFormPublish'],
  'POST /api/forms/:id/status': ['signupForms'],
  // Campaigns, pictures, brand and the owner's own fields.
  // The team, the open business and the bell.
  'DELETE /api/team/invites/:id': ['teamInvites'],
  'DELETE /api/team/members/:id': ['teamMembers', 'teamInvites', 'sessionBusiness'],
  'PATCH /api/team/members/:id': ['memberRole', 'teamInvites'],
  'POST /api/businesses/join': ['memberRole', 'teamInvites', 'sessionBusiness'],
  'POST /api/businesses/switch': ['sessionBusiness'],
  'POST /api/notices/seen': ['noticeSeen'],
  'POST /api/team/invites': ['teamInvites'],
  'POST /api/team/invites/:id/resend': ['teamInvites'],
  'DELETE /api/campaign-folders/:id': ['campaignFolders'],
  'DELETE /api/pictures/:id': ['pictureChange'],
  'DELETE /api/subscriber-fields/:id': ['subscriberFields', 'subscriberValues'],
  'POST /api/preferences': ['settings'],
  'POST /api/preferences/preview': ['settings'],
  'PATCH /api/brand': ['brand'],
  'PATCH /api/campaign-folders/:id': ['campaignFolders'],
  'PATCH /api/campaigns/:id': ['campaignFiling'],
  'PATCH /api/files/:id': ['files'],
  'PATCH /api/pictures/:id': ['pictureChange'],
  'PATCH /api/subscriber-fields/:id': ['subscriberFields'],
  'PATCH /api/subscribers/:id': ['subscriberProfile', 'subscriberValues'],
  'POST /api/campaign-folders': ['campaignFolders'],
  'POST /api/campaigns/bulk': ['campaignFiling', 'campaignDelete'],
  'POST /api/group-suggestions': ['groupOwnerCreate', 'groupRule'],
  'POST /api/imports/:id/update-existing': ['subscriberValues', 'importBatch'],
  'POST /api/pictures': ['pictureAdd'],
  'POST /api/subscriber-fields': ['subscriberFields'],
  'POST /api/subscribers/bulk': ['subscribers', 'suppressions', 'members'],
  'POST /api/subscribers/bulk/preview': ['subscribers'],
  'POST /api/subscribers/export': ['subscribers'],
  // The owner's keys, and the addresses of the owner's own systems.
  'DELETE /api/webhooks/:id': ['webhooks'],
  'PATCH /api/webhooks/:id': ['webhooks'],
  'POST /api/api-keys': ['apiKeys'],
  'POST /api/api-keys/:id/revoke': ['apiKeys'],
  'POST /api/api-keys/invites/resume': ['apiInvites'],
  'POST /api/webhooks': ['webhooks'],
  'POST /api/webhooks/:id/pause': ['webhooks'],
  'POST /api/webhooks/:id/resume': ['webhooks'],
  'POST /api/webhooks/:id/secret': ['webhooks'],
  'POST /api/webhooks/:id/test': ['webhooks'],
};

describe('AI-1 / FT2-AC-2: the assistant role is refused on every owner-commit operation', () => {
  let t: TestApp; let shop: TestTenant; let s: Session; let su: Awaited<ReturnType<typeof connectSuperuser>>;

  /** A fingerprint of everything the owner-commit routes write, as the superuser sees it (RLS does not apply to it). */
  const TABLES = ['subscribers', 'consent_records', 'suppressions', 'broadcasts', 'groups', 'group_members', 'automations', 'templates', 'test_sends', 'import_batches', 'import_rows', 'jobs', 'setup_step_skips', 'assistant_conversations', 'signup_forms', 'signup_form_versions', 'campaign_folders', 'pictures', 'brand_styles', 'subscriber_fields', 'subscriber_field_values'];
  const args = (op: Op): unknown[] => (NO_TENANT_PARAM(op.sql) ? [] : [shop.id]);
  const fingerprint = async (): Promise<string> => {
    const parts: string[] = [];
    for (const tbl of TABLES) {
      const col = tbl === 'tenants' ? 'id' : 'tenant_id';
      parts.push(`${tbl}=${(await su.query<{ h: string }>(`SELECT COALESCE(md5(string_agg(x::text, '|' ORDER BY x::text)), 'empty') AS h FROM ${tbl} x WHERE ${col} = $1`, [shop.id])).rows[0]!.h}`);
    }
    parts.push(`tenants=${(await su.query<{ h: string }>(`SELECT md5(x::text) AS h FROM tenants x WHERE id = $1`, [shop.id])).rows[0]!.h}`);
    return parts.join(';');
  };

  before(async () => {
    assert.ok(clusterIsUp(), 'the PostgreSQL cluster must be running: bash scripts/db-up.sh');
    t = await createTestApp({ label: 'ft2ai1', assistant: true });
    su = await connectSuperuser(t.database);
    shop = await createTenant(t.db, 'ai1shop');
    s = await signIn(t, shop);
    // Real rows in every table the operations touch, made through the owner's own routes where one exists.
    await su.query(`INSERT INTO subscribers (tenant_id, email, status, consent_mode, unsubscribe_token, source, pending_expires_at) VALUES ($1,'a@ai1.example','PENDING','double_opt_in','aaaaaaaaaaaaaaaaaaaaaaaaaa','dashboard', now() + interval '7 days'), ($1,'p@ai1.example','PENDING','double_opt_in','bbbbbbbbbbbbbbbbbbbbbbbbbb','dashboard', now() + interval '7 days')`, [shop.id]);
    await su.query(`INSERT INTO broadcasts (tenant_id, subject, body_text, has_advertising_label, has_sender_identification, has_optout_instructions, lint_status, lint_checked_at) SELECT $1, 'draft', 'body', true, true, true, 'pass', now() WHERE NOT EXISTS (SELECT 1 FROM broadcasts WHERE tenant_id = $1 AND status = 'draft')`, [shop.id]);
    await su.query(`INSERT INTO groups (tenant_id, name, name_origin, owner_saved_at) VALUES ($1, 'owner group', 'owner_typed', now())`, [shop.id]);
    await su.query(`INSERT INTO templates (tenant_id, name, subject, body_text, created_by_actor, owner_saved_at, created_at, updated_at) VALUES ($1,'owner tpl','s','b','user', now(), now(), now())`, [shop.id]);
    await su.query(`WITH a AS (INSERT INTO automations (tenant_id, name, trigger_kind, created_at, updated_at) VALUES ($1,'סדרה','subscribed', now(), now()) RETURNING id), b AS (
      INSERT INTO broadcasts (tenant_id, subject, body_text, audience_kind, automation_id, has_advertising_label, has_sender_identification, has_optout_instructions, lint_status, lint_checked_at) SELECT $1, 'step', 'body', NULL, a.id, true, true, true, 'pass', now() FROM a RETURNING id, automation_id)
      INSERT INTO automation_steps (id, tenant_id, automation_id, kind, position, delay_minutes, since, broadcast_id) SELECT id, $1, automation_id, 'message', 1, 0, now(), id FROM b`, [shop.id]);
    await su.query(`INSERT INTO groups (tenant_id, name, name_origin) VALUES ($1, 'assistant proposal', 'assistant')`, [shop.id]);
    await su.query(`INSERT INTO templates (tenant_id, name, subject, body_text, created_by_actor, created_at, updated_at) VALUES ($1,'assistant tpl','s','b','assistant', now(), now())`, [shop.id]);
    await su.query(`INSERT INTO test_sends (tenant_id, source_kind, requested_by, requested_at) VALUES ($1,'neutral','user', now())`, [shop.id]);
    await su.query(`INSERT INTO suppressions (tenant_id, email, reason) VALUES ($1,'s@ai1.example','manual')`, [shop.id]);
    await pasteBatch(t, s, ['x@ai1-import.example']);
    // A real conversation row (a finished turn), through the owner's chat route.
    const turn = await api<{ turnId: string }>(t, s, 'POST', '/api/assistant/messages', { text: 'שלום' });
    assert.equal(turn.status, 200, JSON.stringify(turn.body));
    for (let i = 0; i < 400; i++) {
      const v = await api<{ status: string }>(t, s, 'GET', `/api/assistant/turns/${turn.body.turnId}`);
      if (v.body.status !== 'running') break;
      await new Promise((r) => setTimeout(r, 15));
    }
  });
  after(async () => { await su?.end().catch(() => {}); await t?.drop(); });

  it('1. PARITY: every owner-commit route has a row, and every row is an owner-commit route', () => {
    assert.deepEqual(Object.keys(ROUTES).sort(), [...OWNER_COMMIT_ROUTES].sort());
    for (const [route, ops] of Object.entries(ROUTES)) for (const o of ops) assert.ok(OPS[o], `${route} names an unknown operation ${o}`);
    const used = new Set(Object.values(ROUTES).flat());
    for (const k of Object.keys(OPS)) assert.ok(used.has(k), `operation ${k} is mapped to no route (dead row)`);
  });

  it('2. REFUSAL: each operation as the assistant is rejected or changes zero rows, and the whole tenant state is byte-identical afterwards', async () => {
    const before = await fingerprint();
    const outcomes: string[] = [];
    for (const [name, op] of Object.entries(OPS)) {
      let outcome = 'rejected';
      try {
        const r = await t.db.withAssistant(shop.id, null, async (tx) => {
          await tx.query('SAVEPOINT ai1');
          try { return await tx.query(op.sql, args(op)); } catch (e) { await tx.query('ROLLBACK TO SAVEPOINT ai1'); throw e; }
        });
        // An UPDATE or DELETE the policy hides rows from is a clean refusal: it touches nothing. An INSERT that returns is a defect.
        assert.ok(!/^\s*INSERT/i.test(op.sql), `${name}: the assistant INSERT succeeded`);
        assert.equal(r.rowCount, 0, `${name}: the assistant changed ${r.rowCount} row(s)`);
        outcome = 'zero rows';
      } catch (e) {
        if (e instanceof assert.AssertionError) throw e;
        assert.match((e as Error).message, /permission denied|row-level security|violates|does not exist|cannot|must|not allowed|check constraint/i, `${name}: unexpected failure ${(e as Error).message}`);
      }
      outcomes.push(`${name}: ${outcome}`);
    }
    assert.equal(await fingerprint(), before, `state changed after refused attempts\n${outcomes.join('\n')}`);
  });

  it('3. NEGATIVE CONTROL (rows): the same statements as the OWNER role change rows, so a refusal above is not a typo or a no-op', async () => {
    for (const [name, op] of Object.entries(OPS)) {
      if (op.kind !== 'rows') continue;
      let changed: number | null = null; let why = '';
      await t.db.withTenant(shop.id, async (tx) => {
        await tx.query('SAVEPOINT ctl');
        try { changed = (await tx.query(op.sql, args(op))).rowCount; } catch (e) { changed = -1; why = (e as Error).message; }
        await tx.query('ROLLBACK TO SAVEPOINT ctl');
      });
      // A few owner statements are legitimately refused by app-level triggers on this synthetic state; the control only needs the
      // statement to be well-formed and to reach rows, which `changed >= 1` shows.
      const accepted = changed !== null && (changed as number) >= 1;
      assert.ok(accepted, `${name}: the owner role changed ${changed} rows (${why}), so the control cannot tell a refusal from a typo`);
    }
  });

  it('4. NEGATIVE CONTROL (grants): where the assistant holds no grant at all, the app role holds the privilege and the assistant does not', async () => {
    const verb = (sql: string): 'INSERT' | 'UPDATE' | 'DELETE' => (/^\s*INSERT/i.test(sql) ? 'INSERT' : /^\s*DELETE/i.test(sql) ? 'DELETE' : 'UPDATE');
    for (const [name, op] of Object.entries(OPS)) {
      if (op.kind !== 'grant') continue;
      for (const tbl of op.tables) {
        const v = verb(op.sql);
        const q = v === 'DELETE' ? `has_table_privilege($1, $2, 'DELETE')` : `has_any_column_privilege($1, $2, '${v}')`;
        const asst = (await su.query<{ p: boolean }>(`SELECT ${q} AS p`, ['swenlly_assistant', tbl])).rows[0]!.p;
        assert.equal(asst, false, `${name}: the assistant role holds ${v} on ${tbl}`);
        // ...and for every owner-writable table the owner path really has the privilege (so the owner route can work at all).
        if (tbl === op.tables[0] && !['setup_milestones', 'assistant_conversations'].includes(tbl)) {
          const app = (await su.query<{ p: boolean }>(`SELECT ${q} AS p`, ['swenlly_app', tbl])).rows[0]!.p;
          if (!app) {
            // Written only by the system role (billing, quarantine release, drive): the control is that the SYSTEM role holds it.
            const sys = (await su.query<{ p: boolean }>(`SELECT ${q} AS p`, ['swenlly_system', tbl])).rows[0]!.p;
            assert.ok(sys, `${name}: no role holds ${v} on ${tbl}: the control is vacuous`);
          }
        }
      }
      // And the attempt itself, as the assistant, is an error (not merely zero rows) because there is no grant to read the target either.
      await assert.rejects(t.db.withAssistant(shop.id, null, (tx) => tx.query(op.sql, args(op))), /permission denied|relation .* does not exist|row-level security/i, `${name}`);
    }
  });

  it('5. GRANT MATRIX: no table grants the assistant DELETE or TRUNCATE; its writable tables are exactly the prepare set', async () => {
    const del = await su.query<{ t: string }>(`SELECT c.relname AS t FROM pg_class c WHERE c.relnamespace = 'public'::regnamespace AND c.relkind IN ('r','p') AND (has_table_privilege('swenlly_assistant', c.oid, 'DELETE') OR has_table_privilege('swenlly_assistant', c.oid, 'TRUNCATE'))`);
    assert.deepEqual(del.rows, [], 'the assistant may delete or truncate nothing');
    const writable = (await su.query<{ t: string }>(`SELECT DISTINCT c.relname AS t FROM pg_class c WHERE c.relnamespace = 'public'::regnamespace AND c.relkind IN ('r','p') AND (has_any_column_privilege('swenlly_assistant', c.oid, 'INSERT') OR has_any_column_privilege('swenlly_assistant', c.oid, 'UPDATE')) ORDER BY 1`)).rows.map((r) => r.t);
    assert.deepEqual(writable, ['assistant_conversations', 'assistant_turn_events', 'assistant_turns', 'assistant_usage', 'assistant_messages', 'assistant_platform_spend', 'audit_log', 'broadcasts', 'groups', 'jobs', 'templates', 'test_sends'].sort());
    // Shown to fail: widen one grant and the matrix names it.
    await su.query(`GRANT UPDATE (status) ON subscribers TO swenlly_assistant`);
    try {
      const again = (await su.query<{ t: string }>(`SELECT DISTINCT c.relname AS t FROM pg_class c WHERE c.relnamespace = 'public'::regnamespace AND c.relkind IN ('r','p') AND has_any_column_privilege('swenlly_assistant', c.oid, 'UPDATE') ORDER BY 1`)).rows.map((r) => r.t);
      assert.ok(again.includes('subscribers'));
    } finally { await su.query(`REVOKE UPDATE (status) ON subscribers FROM swenlly_assistant`); }
  });

  it('6. SHOWN TO FAIL (once, on purpose): with UPDATE (status) granted on subscribers, the refusal test would go red', async () => {
    await su.query(`GRANT UPDATE (status) ON subscribers TO swenlly_assistant`);
    try {
      const r = await t.db.withAssistant(shop.id, null, (tx) => tx.query(OPS['subscribers']!.sql, [shop.id])).then((x) => x.rowCount, () => 'rejected');
      assert.notEqual(r, 'rejected', 'the widened grant must make the attempt succeed or hide rows, i.e. the control can see a breach');
    } finally { await su.query(`REVOKE UPDATE (status) ON subscribers FROM swenlly_assistant`); }
  });

  void NEVER_AGAIN;
});
