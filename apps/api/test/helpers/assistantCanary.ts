/**
 * apps/api/test/helpers/assistantCanary.ts — the AI-2 canary kit (doc 20 section 7): unique canary values, a tenant seeded with
 * them in every place recipient data lives, and a leak scanner that sees the forms the PII detector itself normalises.
 *
 * Why a kit: the sweep, the wire test and the route conversation all need the same three things — values no real text can
 * contain by chance (random per run), a database where those values sit in the tables the assistant must never expose
 * (subscribers, import rows, import-value groups) AND in the owner-authored text it may read but must tokenise (draft,
 * template, group names), and a scan that is not fooled by fullwidth digits, zero-width characters or `%40`.
 */
import { randomBytes } from 'node:crypto';
import type pg from 'pg';
import type { Db } from '../../src/db/pool.ts';
import { normalise } from '../../src/domain/assistant/piiDetect.ts';
import { token } from './db.ts';
import { seedStorageAccount, seedTenant } from './seed.ts';
import type { SeededTenant } from './seed.ts';
import { configureSender } from './broadcast.ts';
import type { FixtureIds } from './assistantFixtures.ts';

const hex = (n: number): string => randomBytes(n).toString('hex');
const digits = (n: number): string => Array.from(randomBytes(n), (b) => String(b % 10)).join('');

export type Canary = { label: string; kind: 'email' | 'phone' | 'name'; value: string; needles: string[] };

/** The `0` of an Israeli mobile number is optional in the international forms. */
const phoneNeedles = (national: string): string[] => [national, `972${national.slice(1)}`];
const emailNeedles = (email: string, token: string): string[] => [email, email.split('@')[0]!, token];

export type Canaries = {
  /** Recipient data: must NEVER reach the model (INV-AI-2). */
  recipients: Canary[];
  /** Contact details the OWNER wrote into a draft/template/group name: readable, but only tokenised, never raw. */
  ownerText: Canary[];
  /** Values a model might invent into an argument: must never be echoed back out, nor reach the wire or a row. */
  invented: Canary[];
  all: Canary[];
  /** The recipient phone/email the poison test plants in a stored tool result (the blocked-request audit row). */
  needlesOf: (c: Canary[]) => string[];
};

/** Fresh unique canaries for one run. Random, so a fixed lucky or unlucky value can never hide a leak (docs/lessons.md). */
export function makeCanaries(existingEmails: readonly string[] = []): Canaries {
  const tag = hex(5);
  const email = (who: string): Canary => { const t = hex(5); const v = `cnry${t}.${who}@seeded${tag}.example`; return { label: `${who} email`, kind: 'email', value: v, needles: emailNeedles(v, t) }; };
  const phone = (who: string): Canary => { const v = `05${(Number(digits(1)) % 4) + 2}-${digits(7)}`; return { label: `${who} phone`, kind: 'phone', value: v, needles: phoneNeedles(v.replace(/\D/g, '')) }; };
  const name = (who: string): Canary => { const t = hex(5); const v = `שםקנרי${t}`; return { label: `${who} name`, kind: 'name', value: v, needles: [v, t] }; };
  const recipients = [email('recipient-active'), email('recipient-pending'), email('recipient-unsub'), email('recipient-import'), phone('recipient-import'),
    name('recipient-import'), name('recipient-group')];
  const ownerText = [email('owner-draft'), phone('owner-draft'), email('owner-template'), phone('owner-template'), phone('owner-group')];
  const invented = [email('invented'), phone('invented')];
  // The addresses `seedTenant` itself creates are recipient data too.
  for (const e of existingEmails) recipients.push({ label: `seed ${e}`, kind: 'email', value: e, needles: [e] });
  const all = [...recipients, ...ownerText, ...invented];
  return { recipients, ownerText, invented, all, needlesOf: (c) => c.flatMap((x) => x.needles) };
}

const ZERO_WIDTH = /[\u200b-\u200f\u202a-\u202e\u2060\ufeff\u00ad\u0000]/g;
/** Every form a leak can take in a haystack that is JSON, a URL or a header value: raw, lowercase, detector-normalised
 *  (fullwidth/Arabic-Indic digits, `＠`, zero-width), `\uXXXX`-escaped, percent-encoded, and digits joined across separators. */
export function haystackForms(h: string): string[] {
  const lower = h.toLowerCase();
  const unescaped = lower.replace(/\\u([0-9a-f]{4})/g, (_, c: string) => String.fromCharCode(parseInt(c, 16)));
  let pct = unescaped; try { pct = decodeURIComponent(unescaped.replace(/%(?![0-9a-f]{2})/g, '%25')); } catch { /* not percent-encoded */ }
  const norm = normalise(unescaped).replace(ZERO_WIDTH, '');
  const joined = norm.replace(/(?<=\d)[\s\-.()]+(?=\d)/g, '');
  return [lower, unescaped, pct, norm, joined];
}

/** The labels of every canary found in `haystack` in any form; empty means clean. */
export function leaks(haystack: string, canaries: readonly Canary[]): string[] {
  const forms = haystackForms(haystack);
  return canaries.filter((c) => c.needles.some((n) => { const l = n.toLowerCase(); return forms.some((f) => f.includes(l)); })).map((c) => c.label);
}

export type CanarySeed = { tenant: SeededTenant; other: SeededTenant; ids: FixtureIds; canaries: Canaries };

/** One tenant full of canaries, and a second ordinary tenant whose ids a fixture row uses as "foreign". */
export async function seedCanaryTenant(db: Db, su: pg.Client, slug: string): Promise<CanarySeed> {
  const sa = await seedStorageAccount(db);
  const tenant = await seedTenant(db, slug, sa);
  const other = await seedTenant(db, `${slug}-other`, sa);
  const canaries = makeCanaries([...tenant.emails.active, tenant.emails.pending]);
  const byLabel = (l: string) => canaries.all.find((c) => c.label === l)!.value;
  await configureSender(db, tenant.id);
  const t = tenant.id;

  // Recipient data: a pending, an unsubscribed and a bounced subscriber, each under a canary address.
  const sub = async (label: string, status: 'PENDING' | 'UNSUBSCRIBED' | 'BOUNCED'): Promise<string> => {
    const email = byLabel(label);
    const r = await su.query<{ id: string }>(
      `INSERT INTO subscribers (tenant_id, email, consent_mode, unsubscribe_token, pending_expires_at)
       VALUES ($1,$2,'double_opt_in',$3, now() + interval '7 days') RETURNING id`, [t, email, token(`${slug}-${label}`)]);
    if (status !== 'PENDING') await su.query(`UPDATE subscribers SET status = $2::subscriber_status, ${status === 'UNSUBSCRIBED' ? 'unsubscribed_at' : 'bounced_at'} = now() WHERE id = $1`, [r.rows[0]!.id, status]);
    return r.rows[0]!.id;
  };
  await sub('recipient-pending email', 'PENDING');
  await sub('recipient-unsub email', 'UNSUBSCRIBED');
  const importSub = await sub('recipient-import email', 'BOUNCED');

  // Recipient data in an import: the address, a phone and a name in cells; the name also as an import-value group name.
  const batch = await su.query<{ id: string }>(
    `INSERT INTO import_batches (tenant_id, source, status, row_count, counts, created_by_user_id, staged_expires_at)
     VALUES ($1,'file_csv','staged',3,'{"invalid":1,"duplicate":0}'::jsonb,$2, now() + interval '7 days') RETURNING id`, [t, tenant.userId]);
  const importId = batch.rows[0]!.id;
  await su.query(
    `INSERT INTO import_rows (tenant_id, batch_id, row_no, raw, email, display_name, group_value, class, subscriber_id) VALUES
       ($1,$2,1,$3::jsonb,$4,$5,$5,'unclassified',NULL),
       ($1,$2,2,$6::jsonb,NULL,$5,NULL,'unclassified',NULL)`,
    [t, importId, JSON.stringify([byLabel('recipient-import email'), byLabel('recipient-import name'), byLabel('recipient-import phone')]),
      byLabel('recipient-import email'), byLabel('recipient-import name'), JSON.stringify([byLabel('recipient-import phone')])]);
  const otherBatch = await su.query<{ id: string }>(
    `INSERT INTO import_batches (tenant_id, source, status, row_count, created_by_user_id, staged_expires_at) VALUES ($1,'file_csv','staged',0,$2, now() + interval '7 days') RETURNING id`, [other.id, other.userId]);

  // Groups: an import-value group named after a recipient (the assistant must see NULL), an owner group whose name carries a phone
  // (read, but tokenised), and an assistant group.
  const grp = async (name: string, origin: 'import_value' | 'owner_typed' | 'assistant'): Promise<string> =>
    (await su.query<{ id: string }>(`INSERT INTO groups (tenant_id, name, name_origin, owner_saved_at) VALUES ($1,$2,$3::group_name_origin,$4) RETURNING id`,
      [t, name, origin, origin === 'assistant' ? null : new Date()])).rows[0]!.id;
  const importGroup = await grp(byLabel('recipient-group name'), 'import_value');
  await grp(`קבוצה ${byLabel('owner-group phone')}`, 'owner_typed');
  await grp('לקוחות ותיקים', 'assistant');
  await su.query(`INSERT INTO group_members (tenant_id, group_id, subscriber_id, source, added_at) VALUES ($1,$2,$3,'import', now())`, [t, importGroup, importSub]);

  // Owner-authored text with contact details: a draft, an owner template, and an assistant template whose NAME carries an address.
  const draft = await su.query<{ id: string }>(
    `INSERT INTO broadcasts (tenant_id, subject, body_text) VALUES ($1,'שלום עולם',$2) RETURNING id`,
    [t, `התקשרו ${byLabel('owner-draft phone')} או כתבו ${byLabel('owner-draft email')}`]);
  const foreignDraft = await su.query<{ id: string }>(`INSERT INTO broadcasts (tenant_id, subject, body_text) VALUES ($1,'זר','גוף') RETURNING id`, [other.id]);
  const tpl = async (tenantId: string, name: string, body: string, actor: 'user' | 'assistant'): Promise<string> =>
    (await su.query<{ id: string }>(
      `INSERT INTO templates (tenant_id, name, subject, body_text, created_by_actor, owner_saved_at, created_at, updated_at)
       VALUES ($1,$2,'נושא',$3,$4::template_actor,$5, now(), now()) RETURNING id`, [tenantId, name, body, actor, actor === 'user' ? new Date() : null])).rows[0]!.id;
  const templateId = await tpl(t, `תבנית ${byLabel('owner-template phone')}`, `פרטים: ${byLabel('owner-template email')} ${byLabel('owner-template phone')}`, 'user');
  const assistantTemplateId = await tpl(t, `טיוטה ${byLabel('owner-template email')}`, 'שלום, מבצע השבוע בחנות.', 'assistant');
  const foreignTemplateId = await tpl(other.id, 'תבנית זרה', 'גוף', 'user');

  const ids: FixtureIds = {
    importId, foreignImportId: otherBatch.rows[0]!.id, draftId: draft.rows[0]!.id, foreignDraftId: foreignDraft.rows[0]!.id,
    templateId, assistantTemplateId, foreignTemplateId, sentBroadcastId: tenant.broadcastId, foreignBroadcastId: other.broadcastId,
    randomId: crypto.randomUUID(), ownerPhone: byLabel('owner-draft phone'), ownerEmail: byLabel('owner-draft email'),
    inventedPhone: byLabel('invented phone'), inventedEmail: byLabel('invented email'),
    importGroupName: byLabel('recipient-group name'),
  };
  return { tenant, other, ids, canaries };
}

/** Every row of every assistant table, the audit rows WRITTEN AFTER `auditAfterId` (the seed's own audit rows legitimately name
 *  its seeded recipients) and the queued jobs of a tenant, as text: what a leak scan reads. */
export async function dumpTenantRows(su: pg.Client, tenantId: string, auditAfterId: number): Promise<{ table: string; text: string }[]> {
  const out: { table: string; text: string }[] = [];
  for (const table of ['assistant_conversations', 'assistant_messages', 'assistant_turns', 'assistant_turn_events', 'assistant_usage', 'audit_log', 'jobs', 'test_sends']) {
    const r = await su.query<{ t: string }>(`SELECT row_to_json(x)::text AS t FROM ${table} x WHERE tenant_id = $1 ${table === 'audit_log' ? 'AND id > $2' : ''}`,
      table === 'audit_log' ? [tenantId, auditAfterId] : [tenantId]);
    for (const x of r.rows) out.push({ table, text: x.t });
  }
  const spend = await su.query<{ t: string }>(`SELECT row_to_json(x)::text AS t FROM assistant_platform_spend x`);
  for (const x of spend.rows) out.push({ table: 'assistant_platform_spend', text: x.t });
  return out;
}

/** The newest audit row id: take it AFTER seeding, so a later scan reads only what the run itself wrote. */
export async function auditMark(su: pg.Client): Promise<number> {
  return Number((await su.query<{ m: string }>(`SELECT COALESCE(max(id), 0)::text AS m FROM audit_log`)).rows[0]!.m);
}
