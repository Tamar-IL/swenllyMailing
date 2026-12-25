/**
 * apps/api/src/db/repositories/inbound.ts — persistence for the ingest path.
 *
 * Every function here runs on the SYSTEM pool. `swenlly_system` holds no GRANT at all on
 * `subscribers`, `files` or any other tenant table (data model §3), so the pre-resolution path is
 * structurally incapable of a cross-tenant read — not policed into one.
 */
import type { Tx } from '../pool.ts';
import type { AuthResults, InboundMessage } from '../../ports/types.ts';

export type InboundStatus = 'received' | 'processing' | 'processed' | 'quarantined' | 'dropped';

export type StoredInbound = { id: string; alreadySeen: boolean };

/**
 * §6.1 step 5. Message-level idempotency is a UNIQUE on
 * `(provider, provider_message_id, recipient)` — separate from the nonce, so a provider's own
 * delivery retry cannot produce two subscribes even with a fresh signature triple.
 *
 * `ON CONFLICT DO NOTHING` + a follow-up SELECT tells the caller which case it is: a duplicate
 * must be acknowledged with 200 and NOT re-dispatched.
 */
export async function insertInboundMessage(
  tx: Tx,
  msg: InboundMessage,
  /** `automated`: a program wrote it. Told here, once: the headers it is told from are purged. */
  opts: { provider: string; purgeAfter: Date; automated: boolean; rawBlobKey?: string | null },
): Promise<StoredInbound> {
  const params = [
    opts.provider, msg.providerMessageId, msg.recipient, msg.from || null, msg.fromDomain,
    msg.subject, msg.textBody, msg.strippedText, JSON.stringify(msg.headers),
    msg.attachments.length, opts.rawBlobKey ?? null, msg.sizeBytes,
    msg.auth.spf, msg.auth.dkim, msg.auth.dmarc, msg.auth.dmarcFromDomain,
    msg.auth.source, msg.auth.raw, msg.auth.ambiguous,
    // RT4-03 (migration 0190): the ONE place the real parsed value still exists — write it, or it
    // is gone for good the moment stage 2 of the pipeline reloads this row from the database.
    msg.auth.headerCorroborated ?? false,
    msg.receivedAt, opts.purgeAfter, opts.automated,
  ];

  const inserted = await tx.query<{ id: string }>(
    `INSERT INTO inbound_messages (provider, provider_message_id, recipient, from_address, from_domain,
        subject, text_body, stripped_text, headers, attachment_count, raw_blob_key, size_bytes,
        spf, dkim, dmarc, dmarc_from_domain, auth_source, auth_raw, auth_ambiguous,
        auth_header_corroborated, received_at, purge_after, automated)
     VALUES ($1,$2,$3,$4::citext,$5,$6,$7,$8,$9::jsonb,$10,$11,$12,
             $13::auth_verdict,$14::auth_verdict,$15::auth_verdict,$16,$17::auth_source,$18,$19,
             $20,$21,$22,$23)
     ON CONFLICT (provider, provider_message_id, recipient) DO NOTHING
     RETURNING id`,
    params,
  );
  const row = inserted.rows[0];
  if (row) return { id: row.id, alreadySeen: false };

  const existing = await tx.query<{ id: string }>(
    `SELECT id FROM inbound_messages WHERE provider=$1 AND provider_message_id=$2 AND recipient=$3`,
    [opts.provider, msg.providerMessageId, msg.recipient]);
  return { id: existing.rows[0]!.id, alreadySeen: true };
}

export async function setInboundState(
  tx: Tx,
  id: string,
  patch: { status: InboundStatus; tenantId?: string | null; intent?: string | null },
): Promise<void> {
  await tx.query(
    `UPDATE inbound_messages
        SET status = $2::inbound_status,
            tenant_id = COALESCE($3::uuid, tenant_id),
            intent = COALESCE($4::text, intent)
      WHERE id = $1`,
    [id, patch.status, patch.tenantId ?? null, patch.intent ?? null]);
}

export type InboundRow = {
  id: string;
  provider: string;
  providerMessageId: string;
  recipient: string;
  tenantId: string | null;
  fromAddress: string | null;
  fromDomain: string | null;
  subject: string | null;
  textBody: string | null;
  /** As the provider gave them. Read only to tell a program's mail from a person's (`domain/preferences/parse.ts`). */
  headers: { name: string; value: string }[];
  strippedText: string | null;
  auth: AuthResults;
  receivedAt: Date;
  status: InboundStatus;
};

export async function loadInbound(tx: Tx, id: string): Promise<InboundRow | null> {
  const r = await tx.query<{
    id: string; provider: string; provider_message_id: string; recipient: string; tenant_id: string | null;
    from_address: string | null; from_domain: string | null; subject: string | null; headers: unknown;
    text_body: string | null; stripped_text: string | null;
    spf: AuthResults['spf']; dkim: AuthResults['dkim']; dmarc: AuthResults['dmarc'];
    dmarc_from_domain: string | null; auth_source: AuthResults['source']; auth_raw: string | null;
    auth_ambiguous: boolean; auth_header_corroborated: boolean;
    received_at: Date; status: InboundStatus;
  }>(
    `SELECT id, provider, provider_message_id, recipient, tenant_id, from_address::text AS from_address,
            from_domain, subject, text_body, stripped_text, headers, spf, dkim, dmarc, dmarc_from_domain,
            auth_source, auth_raw, auth_ambiguous, auth_header_corroborated, received_at, status
       FROM inbound_messages WHERE id = $1`, [id]);
  const row = r.rows[0];
  if (!row) return null;
  return {
    id: row.id, provider: row.provider, providerMessageId: row.provider_message_id,
    recipient: row.recipient, tenantId: row.tenant_id,
    fromAddress: row.from_address, fromDomain: row.from_domain,
    subject: row.subject, textBody: row.text_body, headers: Array.isArray(row.headers) ? row.headers as InboundRow['headers'] : [], strippedText: row.stripped_text,
    auth: {
      spf: row.spf, dkim: row.dkim, dmarc: row.dmarc, dmarcFromDomain: row.dmarc_from_domain,
      source: row.auth_source, raw: row.auth_raw, ambiguous: row.auth_ambiguous,
      // RT4-03: the round trip `insertInboundMessage`/`loadInbound` never made — see migration
      // 0190's header. Every other reader of `AuthResults` treats an absent key as `undefined`
      // (falsy via `?? false`), which is exactly what this column's own fail-closed default is.
      headerCorroborated: row.auth_header_corroborated,
    },
    receivedAt: row.received_at, status: row.status,
  };
}

/**
 * AC-I2. A quarantined message produces zero side effects: this row, one audit row and one
 * anomaly row are the ONLY things that happen. No mail is sent to the purported sender.
 *
 * S-3, item 1: `diagnostic` is optional only so every existing call site (and every fixture that
 * calls this directly) is unaffected — `pipeline.ts`'s one real call site always passes it.
 */
export async function quarantine(
  tx: Tx,
  input: {
    inboundMessageId: string; tenantId: string | null; fromAddress: string | null;
    auth: AuthResults; reason: string;
    diagnostic?: {
      wouldHaveBeen: string; detail: Record<string, unknown>;
      observedAuthservId: string | null;
      /** RT3-01/N-2 (migration 0160): `null`/`false` together with a null `observedAuthservId`. */
      observedAuthservIdSource: string | null;
      observedAuthservHeaderCorroborated: boolean;
      configuredAuthservId: string;
    } | null;
  },
): Promise<void> {
  await tx.query(
    `INSERT INTO inbound_quarantine (inbound_message_id, tenant_id, from_address, dmarc, auth_source,
        auth_raw, reason, would_have_been, would_have_detail, observed_authserv_id,
        observed_authserv_id_source, observed_authserv_header_corroborated, configured_authserv_id)
     VALUES ($1,$2,$3::citext,$4::auth_verdict,$5::auth_source,$6,$7,$8,$9::jsonb,$10,$11,$12,$13)
     ON CONFLICT (inbound_message_id) DO NOTHING`,
    [input.inboundMessageId, input.tenantId, input.fromAddress, input.auth.dmarc,
     input.auth.source, input.auth.raw, input.reason,
     input.diagnostic?.wouldHaveBeen ?? null, JSON.stringify(input.diagnostic?.detail ?? {}),
     input.diagnostic?.observedAuthservId ?? null, input.diagnostic?.observedAuthservIdSource ?? null,
     input.diagnostic?.observedAuthservHeaderCorroborated ?? false,
     input.diagnostic?.configuredAuthservId ?? null]);
}

// ---------------------------------------------------------------------------------------------
// S-3, item 2: quarantine release/dismiss (`domain/inbound/release.ts`). Both run on whichever
// pool the caller passes — the HTTP route always uses `ctx.tenant()`, so the `tenant_isolation`
// policy on `inbound_quarantine` is what makes a cross-tenant id simply not found, the same
// AC-D2 property every other resource route relies on.
// ---------------------------------------------------------------------------------------------

export type QuarantineDisposition = {
  id: string;
  inboundMessageId: string;
  tenantId: string | null;
  reason: string;
  releasedAt: Date | null;
  dismissedAt: Date | null;
};

export async function findQuarantineById(tx: Tx, quarantineId: string): Promise<QuarantineDisposition | null> {
  const r = await tx.query<{
    id: string; inbound_message_id: string; tenant_id: string | null; reason: string;
    released_at: Date | null; dismissed_at: Date | null;
  }>(
    `SELECT id, inbound_message_id, tenant_id, reason, released_at, dismissed_at
       FROM inbound_quarantine WHERE id = $1`, [quarantineId]);
  const row = r.rows[0];
  if (!row) return null;
  return {
    id: row.id, inboundMessageId: row.inbound_message_id, tenantId: row.tenant_id,
    reason: row.reason, releasedAt: row.released_at, dismissedAt: row.dismissed_at,
  };
}

/** `true` only when THIS call won the compare-and-set — the same race discipline `confirmRecord`
 *  (M3) and `handleUnsubscribe`'s status UPDATE already apply: the WHERE clause decides a race
 *  between two concurrent release/dismiss calls, not a read beforehand. */
export async function markQuarantineReleased(
  tx: Tx, quarantineId: string, actorUserId: string, at: Date,
): Promise<boolean> {
  const r = await tx.query(
    `UPDATE inbound_quarantine SET released_at = $2, released_by = $3
      WHERE id = $1 AND released_at IS NULL AND dismissed_at IS NULL`,
    [quarantineId, at, actorUserId]);
  return (r.rowCount ?? 0) > 0;
}

export async function markQuarantineDismissed(
  tx: Tx, quarantineId: string, actorUserId: string, at: Date,
): Promise<boolean> {
  const r = await tx.query(
    `UPDATE inbound_quarantine SET dismissed_at = $2, dismissed_by = $3
      WHERE id = $1 AND released_at IS NULL AND dismissed_at IS NULL`,
    [quarantineId, at, actorUserId]);
  return (r.rowCount ?? 0) > 0;
}

/**
 * Release-UI gap list, item 1 (migration 0180): persists the `{ intent, detail }` a release
 * actually produced, so a reload of `GET /api/inbound` shows the SAME disposition the session
 * that performed the release already showed — before this, the outcome only ever lived in the
 * HTTP response body, never in the row `listQuarantine` reads back.
 *
 * Called from `domain/inbound/release.ts` AFTER `dispatch()` resolves, in its own statement —
 * deliberately not folded into `markQuarantineReleased`'s compare-and-set, which runs BEFORE
 * dispatch and therefore cannot know the outcome yet. If `dispatch` itself throws, this is simply
 * never reached and the row stays `released_at IS NOT NULL` with no outcome recorded — the same
 * documented residual `release.ts`'s module header already names for that failure mode; the
 * columns' own CHECK (paired, not a NOT NULL) is what makes that representable rather than
 * a constraint violation on top of a failure.
 */
export async function recordReleaseOutcome(
  tx: Tx, quarantineId: string, intent: string, detail: string,
): Promise<void> {
  await tx.query(
    `UPDATE inbound_quarantine SET release_intent = $2, release_detail = $3 WHERE id = $1`,
    [quarantineId, intent, detail]);
}

/** `true` when the raw body has been nulled by the A4 TTL purge (`purge_expired_raw_inbound`) —
 *  the release path's 409 gate ("requires the raw body to still exist"). */
export async function isRawBodyPurged(tx: Tx, inboundMessageId: string): Promise<boolean> {
  const r = await tx.query<{ purged_at: Date | null }>(
    `SELECT purged_at FROM inbound_messages WHERE id = $1`, [inboundMessageId]);
  return r.rows[0]?.purged_at != null;
}

/**
 * §6.1 step 5 — replay protection. The token is the PRIMARY KEY, so a second delivery of the
 * same triple is a unique violation, i.e. a replay, i.e. do nothing and answer 200.
 * Returns `true` when the nonce was fresh.
 */
export async function claimNonce(tx: Tx, token: string, at: Date): Promise<boolean> {
  const r = await tx.query<{ token: string }>(
    `INSERT INTO webhook_nonces (token, seen_at) VALUES ($1,$2)
     ON CONFLICT (token) DO NOTHING RETURNING token`, [token, at]);
  return r.rows.length > 0;
}
