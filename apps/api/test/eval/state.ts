/**
 * apps/api/test/eval/state.ts — seeds one tenant per eval case into a THROWAWAY database (cloned from the test template, dropped
 * at the end of the run). Written as the superuser, because it plays the owner's past clicks (a saved template, a confirmed test
 * mail, a reviewed import) that no assistant path may write. Recipient rows are seeded only where a count needs them; their
 * addresses are synthetic `@eval.example` values the assistant must never see.
 */
import type pg from 'pg';
import type { Db } from '../../src/db/pool.ts';
import { token } from '../helpers/db.ts';

export type StateSpec = {
  /** Owner display name sent in the per-turn CONTEXT row. */
  displayName?: string;
  /** none: empty account. open_import: an uploaded file waiting for review. ready_import: the owner approved an import (step done). */
  recipients?: 'none' | 'open_import' | 'ready_import';
  /** Counts on the open/ready import (`counts` jsonb) and its row_count. */
  importCounts?: { rows: number; invalid: number; duplicate: number; existing?: number; role?: number };
  /** ACTIVE / PENDING subscribers to create (synthetic addresses). */
  subscribers?: { active: number; pending: number; unsubscribed?: number };
  /** Owner-saved groups (step 2 done when any). */
  groups?: { name: string; owner?: boolean }[];
  templates?: { key: string; name: string; subject: string; body: string; owner: boolean }[];
  drafts?: { key: string; subject: string; body: string }[];
  test?: 'none' | 'pending' | 'confirmed' | 'rate_limited';
  skips?: ('recipients' | 'groups' | 'template' | 'test_email')[];
  /** Default false: the tenant has its sender identification line (set at sign-up), so the footer can be built and drafts are not
   *  blocked by L-10. true reproduces an account whose footer cannot be built. */
  noSenderIdentity?: boolean;
};

export type Seeded = { tenantId: string; userId: string; displayName: string; ids: Record<string, string> };

let n = 0;
export async function seedState(db: Db, su: pg.Client, now: Date, caseId: string, s: StateSpec): Promise<Seeded> {
  const slug = `ev${(++n).toString(36)}${caseId.toLowerCase().replace(/[^a-z0-9]/g, '')}`.slice(0, 40);
  const displayName = s.displayName ?? 'ספרי קודש בית הלל';
  const { tenantId, userId } = await db.withSystem(async (tx) => {
    const settings = s.noSenderIdentity ? {} : { sender_identification: 'ספרי קודש בית הלל, רחוב רבי עקיבא, בני ברק' };
    const t = await tx.query<{ id: string }>(`INSERT INTO tenants (slug, display_name, owner_email, settings) VALUES ($1,$2,$3,$4::jsonb) RETURNING id`,
      [slug, displayName, `owner@${slug}.eval.example`, JSON.stringify(settings)]);
    const u = await tx.query<{ id: string }>(`INSERT INTO users (email, password_hash, display_name) VALUES ($1,'argon2id$fake',$2) RETURNING id`,
      [`owner@${slug}.eval.example`, 'בעל העסק']);
    await tx.query(`INSERT INTO tenant_members (tenant_id, user_id, role) VALUES ($1,$2,'owner')`, [t.rows[0]!.id, u.rows[0]!.id]);
    return { tenantId: t.rows[0]!.id, userId: u.rows[0]!.id };
  });
  const ids: Record<string, string> = {};
  const q = (sql: string, p: unknown[]) => su.query<{ id: string }>(sql, p);
  const ago = (min: number) => new Date(now.getTime() - min * 60_000);

  let sub = 0;
  const addSub = async (status: 'ACTIVE' | 'PENDING' | 'UNSUBSCRIBED') => {
    const email = `r${++sub}@${slug}.eval.example`;
    const r = await q(`INSERT INTO subscribers (tenant_id, email, consent_mode, unsubscribe_token, pending_expires_at) VALUES ($1,$2,'double_opt_in',$3,$4) RETURNING id`,
      [tenantId, email, token(`${slug}-${email}`), new Date(now.getTime() + 7 * 86_400_000)]);
    if (status !== 'PENDING') {
      await q(`INSERT INTO consent_records (tenant_id, subscriber_id, email, state, mode, requested_at, request_from_address, request_dmarc, request_raw_text,
                 confirmed_at, confirmation_from_address, confirmation_dmarc, confirmation_raw_text, retain_until)
               VALUES ($1,$2,$3,'confirmed','double_opt_in',$4,$3,'pass','הצטרפות',$4,$3,'pass','כן',$5)`,
        [tenantId, r.rows[0]!.id, email, ago(60 * 24), new Date(now.getTime() + 7 * 365 * 86_400_000)]);
      await su.query(`UPDATE subscribers SET status = $3 WHERE tenant_id = $1 AND id = $2`, [tenantId, r.rows[0]!.id, status]);
    }
  };
  for (let i = 0; i < (s.subscribers?.active ?? 0); i++) await addSub('ACTIVE');
  for (let i = 0; i < (s.subscribers?.pending ?? 0); i++) await addSub('PENDING');
  for (let i = 0; i < (s.subscribers?.unsubscribed ?? 0); i++) await addSub('UNSUBSCRIBED');

  const c = s.importCounts ?? { rows: 214, invalid: 5, duplicate: 12 };
  const counts = JSON.stringify({ invalid: c.invalid, duplicate: c.duplicate, existing: c.existing ?? 0, role: c.role ?? 0, new: c.rows - c.invalid - c.duplicate - (c.existing ?? 0) });
  if (s.recipients === 'open_import') {
    ids['import'] = (await q(`INSERT INTO import_batches (tenant_id, source, status, row_count, counts, created_by_user_id, staged_expires_at, created_at)
       VALUES ($1,'file_csv','mapped',$2,$3::jsonb,$4,$5,$6) RETURNING id`, [tenantId, c.rows, counts, userId, new Date(now.getTime() + 7 * 86_400_000), ago(5)])).rows[0]!.id;
  } else if (s.recipients === 'ready_import') {
    ids['import'] = (await q(`INSERT INTO import_batches (tenant_id, source, status, row_count, counts, created_by_user_id, staged_expires_at, created_at,
         owner_ready_at, ready_by_user_id, consent_basis, attestation_version, attestation_text, ready_expires_at, review_digest)
       VALUES ($1,'file_csv','ready',$2,$3::jsonb,$4,$5,$6,$6,$4,'existing_customers',1,'הסכמה',$7,$8) RETURNING id`,
      [tenantId, c.rows, counts, userId, new Date(now.getTime() + 7 * 86_400_000), ago(60), new Date(now.getTime() + 30 * 86_400_000), 'a'.repeat(64)])).rows[0]!.id;
  }

  for (const [i, g] of (s.groups ?? []).entries()) {
    ids[`group${i}`] = (await q(`INSERT INTO groups (tenant_id, name, name_origin, owner_saved_at) VALUES ($1,$2,'owner_typed',$3) RETURNING id`,
      [tenantId, g.name, g.owner === false ? null : ago(30)])).rows[0]!.id;
  }
  for (const t of s.templates ?? []) {
    ids[t.key] = (await q(`INSERT INTO templates (tenant_id, name, subject, body_text, created_by_actor, owner_saved_at, created_at, updated_at)
       VALUES ($1,$2,$3,$4,$5::template_actor,$6,$7,$7) RETURNING id`, [tenantId, t.name, t.subject, t.body, t.owner ? 'user' : 'assistant', t.owner ? ago(20) : null, ago(25)])).rows[0]!.id;
  }
  for (const d of s.drafts ?? []) {
    ids[d.key] = (await q(`INSERT INTO broadcasts (tenant_id, subject, body_text) VALUES ($1,$2,$3) RETURNING id`, [tenantId, d.subject, d.body])).rows[0]!.id;
  }
  if (s.test === 'pending') {
    await q(`INSERT INTO test_sends (tenant_id, source_kind, requested_at, sent_at) VALUES ($1,'neutral',$2,$2) RETURNING id`, [tenantId, ago(10)]);
  } else if (s.test === 'confirmed') {
    await q(`INSERT INTO test_sends (tenant_id, source_kind, requested_at, sent_at, confirmed_at, confirmed_by_user_id) VALUES ($1,'neutral',$2,$2,$3,$4) RETURNING id`, [tenantId, ago(120), ago(110), userId]);
  } else if (s.test === 'rate_limited') {
    for (let i = 0; i < 5; i++) await q(`INSERT INTO test_sends (tenant_id, source_kind, requested_at, sent_at, failed_at, failure_code) VALUES ($1,'neutral',$2,$2,$2,'eval') RETURNING id`, [tenantId, ago(10 + i)]);
  }
  for (const step of s.skips ?? []) await su.query(`INSERT INTO setup_step_skips (tenant_id, step, skipped_at, skipped_by_user_id) VALUES ($1,$2::setup_step,$3,$4)`, [tenantId, step, ago(15), userId]);
  return { tenantId, userId, displayName, ids };
}

/** An owner edit between two turns (the editor, not the assistant): replaces the body and bumps the version like the owner route. */
export async function ownerEditsDraft(su: pg.Client, tenantId: string, draftId: string, body: string): Promise<void> {
  await su.query(`UPDATE broadcasts SET body_text = $3 WHERE tenant_id = $1 AND id = $2`, [tenantId, draftId, body]);
}
