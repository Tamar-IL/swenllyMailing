/**
 * Seeds one complete tenant: a user, subscribers in every consent state, a file with a live copy
 * and a share, a materialised broadcast, and rows in the system tables. Two seeded tenants are
 * what the isolation tests compare against each other.
 */
import type { Db } from '../../src/db/pool.ts';
import { token } from './db.ts';

export type SeededTenant = {
  id: string; slug: string; userId: string;
  activeSubscriberIds: string[]; pendingSubscriberId: string;
  fileId: string; tokenId: string; copyId: string; shareId: string;
  broadcastId: string; recipientIds: string[];
  emails: { active: string[]; pending: string };
};

export async function seedStorageAccount(db: Db): Promise<string> {
  return db.withSystem(async (tx) => {
    const r = await tx.query<{ id: string }>(
      `INSERT INTO storage_accounts (provider, kind, display_name, credential_ref, root_folder_id)
       VALUES ('gdrive','private_share','central drive','GOOGLE_OAUTH_REFRESH_TOKEN','root')
       ON CONFLICT (provider, credential_ref) DO UPDATE SET display_name = excluded.display_name
       RETURNING id`);
    return r.rows[0]!.id;
  });
}

export async function seedTenant(db: Db, slug: string, storageAccountId: string): Promise<SeededTenant> {
  const { tenantId, userId } = await db.withSystem(async (tx) => {
    const t = await tx.query<{ id: string }>(
      `INSERT INTO tenants (slug, display_name, owner_email) VALUES ($1,$2,$3) RETURNING id`,
      [slug, `${slug} publishing`, `owner@${slug}.example`]);
    const u = await tx.query<{ id: string }>(
      `INSERT INTO users (email, password_hash, display_name) VALUES ($1,'argon2id$fake',$2) RETURNING id`,
      [`owner@${slug}.example`, `${slug} owner`]);
    // RT4-05 (fix round 7B): the FIRST membership row for a brand-new tenant, same reasoning as
    // `domain/auth/login.ts#createOwnerUser` — `swenlly_app`'s INSERT on `tenant_members` is
    // revoked, and the owner-only WITH CHECK the remaining grant carries has no pre-existing
    // owner to satisfy for a tenant that was just created in this same transaction. Written on
    // the system pool, alongside the tenant/user rows it depends on, rather than in the
    // `withTenant` block below.
    await tx.query(`INSERT INTO tenant_members (tenant_id, user_id, role) VALUES ($1,$2,'owner')`,
      [t.rows[0]!.id, u.rows[0]!.id]);
    return { tenantId: t.rows[0]!.id, userId: u.rows[0]!.id };
  });

  return db.withTenant(tenantId, async (tx) => {

    const activeEmails = [`a1@${slug}.example`, `a2@${slug}.example`];
    const activeIds: string[] = [];
    for (const email of activeEmails) {
      const s = await tx.query<{ id: string }>(
        `INSERT INTO subscribers (tenant_id, email, consent_mode, unsubscribe_token, pending_expires_at)
         VALUES ($1,$2,'double_opt_in',$3, now() + interval '7 days') RETURNING id`,
        [tenantId, email, token(`${slug}-unsub-${email}`)]);
      const id = s.rows[0]!.id;
      await tx.query(
        `INSERT INTO consent_records (tenant_id, subscriber_id, email, state, mode, requested_at,
            request_from_address, request_dmarc, request_raw_text, confirmed_at,
            confirmation_from_address, confirmation_dmarc, confirmation_raw_text, retain_until)
         VALUES ($1,$2,$3,'confirmed','double_opt_in', now(), $3,'pass','הצטרפות', now(), $3,'pass','כן',
                 now() + interval '7 years')`,
        [tenantId, id, email]);
      await tx.query(`UPDATE subscribers SET status='ACTIVE' WHERE tenant_id=$1 AND id=$2`, [tenantId, id]);
      activeIds.push(id);
    }

    const pendingEmail = `p1@${slug}.example`;
    const pending = await tx.query<{ id: string }>(
      `INSERT INTO subscribers (tenant_id, email, consent_mode, unsubscribe_token, pending_expires_at)
       VALUES ($1,$2,'double_opt_in',$3, now() + interval '7 days') RETURNING id`,
      [tenantId, pendingEmail, token(`${slug}-unsub-pending`)]);

    const file = await tx.query<{ id: string }>(
      `INSERT INTO files (tenant_id, name, size_bytes, sha256, blob_key, created_by)
       VALUES ($1,$2,50000000,repeat('a',64),$3,$4) RETURNING id`,
      [tenantId, `${slug}-catalogue.pdf`, `blob/${slug}/1`, userId]);
    const fileId = file.rows[0]!.id;

    const tok = await tx.query<{ id: string }>(
      `INSERT INTO file_request_tokens (tenant_id, file_id, token) VALUES ($1,$2,$3) RETURNING id`,
      [tenantId, fileId, token(`${slug}-file`)]);

    const copy = await tx.query<{ id: string }>(
      `INSERT INTO file_copies (tenant_id, file_id, storage_account_id, external_id, state, activated_at)
       VALUES ($1,$2,$3,$4,'active', now()) RETURNING id`,
      [tenantId, fileId, storageAccountId, `drive-${slug}-1`]);
    const copyId = copy.rows[0]!.id;

    const share = await tx.query<{ id: string }>(
      `INSERT INTO file_shares (tenant_id, file_id, copy_id, recipient_email, provider_permission_id)
       VALUES ($1,$2,$3,$4,'perm-1') RETURNING id`,
      [tenantId, fileId, copyId, activeEmails[0]!]);

    const bc = await tx.query<{ id: string }>(
      `INSERT INTO broadcasts (tenant_id, subject, body_text, created_by, lint_status,
          has_advertising_label, has_sender_identification, has_optout_instructions)
       VALUES ($1,'עדכון','גוף ההודעה',$2,'pass',true,true,true) RETURNING id`,
      [tenantId, userId]);
    const broadcastId = bc.rows[0]!.id;

    const recipientIds: string[] = [];
    for (const sid of activeIds) {
      const r = await tx.query<{ id: string }>(
        `INSERT INTO broadcast_recipients (tenant_id, broadcast_id, subscriber_id, email)
         VALUES ($1,$2,$3,'placeholder@invalid') RETURNING id`, [tenantId, broadcastId, sid]);
      recipientIds.push(r.rows[0]!.id);
    }
    await tx.query(
      `UPDATE broadcasts SET materialized_at=now(), recipient_count=$3, status='sending'
        WHERE tenant_id=$1 AND id=$2`, [tenantId, broadcastId, recipientIds.length]);

    await tx.query(
      `INSERT INTO delivery_events (tenant_id, provider_event_id, event_type, email, broadcast_id, occurred_at)
       VALUES ($1,$2,'delivered',$3,$4, now())`,
      [tenantId, `evt-${slug}-1`, activeEmails[0]!, broadcastId]);
    await tx.query(
      `INSERT INTO suppressions (tenant_id, email, reason) VALUES ($1,$2,'hard_bounce')`,
      [tenantId, `bounced@${slug}.example`]);
    await tx.query(
      `INSERT INTO requester_allowlist (tenant_id, email) VALUES ($1,$2)`,
      [tenantId, `friend@${slug}.example`]);
    await tx.query(
      `INSERT INTO public_links (tenant_id, file_id, storage_account_id, external_id, link_id, url)
       VALUES ($1,$2,$3,$4,'link-1','https://example.invalid/1')`,
      [tenantId, fileId, storageAccountId, `zoho-${slug}-1`]);
    await tx.query(
      `INSERT INTO copy_intents (tenant_id, file_id, reason, state, new_copy_id)
       VALUES ($1,$2,'first_copy','done',$3)`, [tenantId, fileId, copyId]);
    const req = await tx.query<{ id: string }>(
      `INSERT INTO file_requests (tenant_id, file_id, token_id, requester_email, dmarc_result,
          trust_basis, state, lane_id, resolved_at)
       VALUES ($1,$2,$3,$4,'pass','subscriber','granted','private_share', now()) RETURNING id`,
      [tenantId, fileId, tok.rows[0]!.id, activeEmails[0]!]);
    await tx.query(`UPDATE file_shares SET file_request_id=$3 WHERE tenant_id=$1 AND id=$2`,
      [tenantId, share.rows[0]!.id, req.rows[0]!.id]);
    await tx.query(
      `INSERT INTO audit_log (tenant_id, action, decision, actor_type, actor_email, dmarc_result,
          trust_basis, file_id) VALUES ($1,'file_share.granted','granted','inbound',$2,'pass','subscriber',$3)`,
      [tenantId, activeEmails[0]!, fileId]);

    return {
      id: tenantId, slug, userId,
      activeSubscriberIds: activeIds, pendingSubscriberId: pending.rows[0]!.id,
      fileId, tokenId: tok.rows[0]!.id, copyId, shareId: share.rows[0]!.id,
      broadcastId, recipientIds,
      emails: { active: activeEmails, pending: pendingEmail },
    };
  });
}

/** Rows only the system role can write: inbound ingest and the queue. */
export async function seedSystemRows(db: Db, tenantId: string, slug: string): Promise<void> {
  await db.withSystem(async (tx) => {
    const m = await tx.query<{ id: string }>(
      `INSERT INTO inbound_messages (provider_message_id, recipient, tenant_id, from_address,
          dmarc, auth_source, received_at, purge_after)
       VALUES ($1,$2,$3,$4,'pass','field', now(), now() + interval '14 days') RETURNING id`,
      [`msg-${slug}-1`, `cust-${slug}+subscribe@mg.swenlly.com`, tenantId, `a1@${slug}.example`]);
    await tx.query(
      `INSERT INTO inbound_quarantine (inbound_message_id, tenant_id, from_address, dmarc, auth_source, reason)
       VALUES ($1,$2,$3,'fail','header','dmarc fail')`, [m.rows[0]!.id, tenantId, `spoof@${slug}.example`]);
    await tx.query(`INSERT INTO anomalies (tenant_id, kind, scope_key) VALUES ($1,'inbound.quarantined',$2)`,
      [tenantId, `sender:${slug}`]);
    await tx.query(`INSERT INTO jobs (kind, tenant_id, payload) VALUES ('process_inbound',$1,'{}'::jsonb)`,
      [tenantId]);
  });
}
