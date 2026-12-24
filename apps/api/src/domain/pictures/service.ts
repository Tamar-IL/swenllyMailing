/**
 * apps/api/src/domain/pictures/service.ts — the picture library: upload, list, rename, remove, and the bytes a message carries.
 *
 * TWO PROMISES.
 *   1. A picture's bytes never change. The database grants no update on them, a design stores the picture's id AND its
 *      sha256, and `loadMessagePictures` compares the stored bytes with that digest before a message is built. What the
 *      owner approved is what leaves, or nothing leaves.
 *   2. Removing a picture never breaks a message. One that some draft, template or sent message uses is only hidden from
 *      the library; one that nothing uses is deleted, row and bytes.
 */
import { lockPictures } from './lock.ts';
import { createHash, randomUUID } from 'node:crypto';
import type { Tx } from '../../db/pool.ts';
import type { Db } from '../../db/pool.ts';
import type { BlobStorePort } from '../../ports/types.ts';
import { AppError, NotFoundError } from '../../lib/errors.ts';
import { audit } from '../audit/log.ts';
import type { EmailDesign, PictureFacts } from '../design/model.ts';
import { picturesOf, says } from '../design/model.ts';
import { cleanPicture, PICTURE_LIMITS, type PictureProblem } from './inspect.ts';

export class PictureError extends AppError {
  readonly status: number;
  constructor(status: number, code: PictureProblem | 'picture_library_full' | 'picture_storage_full' | 'picture_not_found' | 'picture_name', detail: Record<string, unknown> = {}) {
    super(code, code, detail);
    this.status = status;
  }
}

export type PictureRow = {
  id: string; name: string; altText: string; contentType: 'image/jpeg' | 'image/png';
  width: number; height: number; sizeBytes: number; sha256: string; blobKey: string; createdAt: Date; deletedAt: Date | null;
};
export type PictureView = Omit<PictureRow, 'blobKey' | 'createdAt' | 'deletedAt' | 'sha256'> & { sha256: string; createdAt: string; usedIn: number };

const COLUMNS = `id, name, alt_text AS "altText", content_type AS "contentType", width, height, size_bytes AS "sizeBytes",
  sha256, blob_key AS "blobKey", created_at AS "createdAt", deleted_at AS "deletedAt"`;

/** How long a picture out of the library is kept after nothing uses it: a draft open in a browser may still bring it back. */
export const HIDDEN_PICTURE_DAYS = 30;
/** A whole catalogue goes in within the hour; a script that never stops does not. */
export const UPLOADS_PER_HOUR = 200;

/** One row per message, template, form or brand that carries a picture. `$1` is the account. */
const HOLDERS = `
  SELECT 'broadcast' AS kind, b.id AS holder, b.subject AS title, b.status::text AS status, b.updated_at AS at, p #>> '{}' AS picture
    FROM broadcasts b, jsonb_path_query(b.design, 'strict $.**.pictureId') p WHERE b.tenant_id = $1 AND b.design IS NOT NULL
  UNION ALL
  SELECT 'broadcast', b.id, b.subject, b.status::text, b.updated_at, p #>> '{}'
    FROM broadcasts b, jsonb_path_query(b.unfinished, 'strict $.**.pictureId') p WHERE b.tenant_id = $1 AND b.unfinished IS NOT NULL
  UNION ALL
  SELECT 'template', t.id, t.name::text, NULL, t.updated_at, p #>> '{}'
    FROM templates t, jsonb_path_query(t.design, 'strict $.**.pictureId') p WHERE t.tenant_id = $1 AND t.design IS NOT NULL
  UNION ALL
  SELECT 'form', f.id, f.name::text, f.status::text, f.updated_at, c.content #>> '{look,picture}'
    FROM signup_forms f
    CROSS JOIN LATERAL (SELECT f.draft AS content UNION ALL SELECT v.content FROM signup_form_versions v WHERE v.tenant_id = f.tenant_id AND v.form_id = f.id AND v.version = f.version) c
   WHERE f.tenant_id = $1 AND f.status <> 'deleted' AND c.content #>> '{look,picture}' IS NOT NULL
  UNION ALL
  SELECT 'brand', s.tenant_id, '', NULL, s.updated_at, s.logo_picture_id::text
    FROM brand_styles s WHERE s.tenant_id = $1 AND s.logo_picture_id IS NOT NULL`;

export const pictureFacts = (p: PictureRow): PictureFacts =>
  ({ pictureId: p.id, sha256: p.sha256, width: p.width, height: p.height, bytes: p.sizeBytes, kind: p.contentType === 'image/png' ? 'png' : 'jpeg' });

/** A picture's own words: nothing at all when a reader would see nothing. */
const cleanAlt = (raw: unknown): string => { const s = cleanLine(raw, 200); return says(s) ? s : ''; };

/** One line, no control or direction characters, cut to length by whole characters. */
export function cleanLine(raw: unknown, max: number): string {
  if (typeof raw !== 'string') return '';
  // eslint-disable-next-line no-control-regex
  const s = raw.slice(0, max * 8).replace(/\s+/g, ' ').replace(/[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]|[\u0000-\u001F\u007F-\u009F\u202A-\u202E\u2066-\u2069\uFEFF\uFFFD]/g, '');
  return [...s.trim()].slice(0, max).join('');
}

/**
 * Bytes first, row second: a crash between them leaves an unreferenced blob, never a row with no picture. The blob key
 * is scoped to this tenant and this id, so deleting one picture can never remove another's identical bytes.
 */
export async function addPicture(
  tenant: <T>(fn: (tx: Tx) => Promise<T>) => Promise<T>, blobStore: BlobStorePort,
  input: { tenantId: string; userId: string; bytes: Buffer; name: string; altText: string; at: Date },
): Promise<PictureView> {
  const clean = await cleanPicture(input.bytes);
  if (!clean.ok) throw new PictureError(clean.problem === 'picture_too_large' ? 413 : 400, clean.problem, { maxBytes: PICTURE_LIMITS.bytes, minSide: PICTURE_LIMITS.minSide, maxSide: PICTURE_LIMITS.maxSide });
  const p = clean.picture;
  const id = randomUUID();
  // The extension is noise in a library that holds nothing but pictures, and the re-encoded file may have another one.
  const name = cleanLine(input.name.replace(/\.(jpe?g|png|gif|webp|heic|bmp)$/i, ''), 120);
  if (name === '') throw new PictureError(400, 'picture_name');
  const sha256 = createHash('sha256').update(p.bytes).digest('hex');
  const blob = await blobStore.put(p.bytes, { sha256, scope: `${input.tenantId}/${id}` });
  try {
    return await tenant(async (tx) => {
      await tx.query(`SELECT pg_advisory_xact_lock(hashtextextended('swenlly.pictures:' || $1::text, 0))`, [input.tenantId]);
      // The bytes of hidden pictures count: they are still kept, for the messages that carry them.
      const held = (await tx.query<{ n: string; bytes: string }>(
        `SELECT count(*) FILTER (WHERE deleted_at IS NULL)::text AS n, COALESCE(sum(size_bytes), 0)::text AS bytes FROM pictures WHERE tenant_id = $1`, [input.tenantId])).rows[0]!;
      if (Number(held.bytes) + p.bytes.length > PICTURE_LIMITS.accountBytes) throw new PictureError(409, 'picture_storage_full', { maxBytes: PICTURE_LIMITS.accountBytes });
      if (Number(held.n) >= PICTURE_LIMITS.perTenant) throw new PictureError(409, 'picture_library_full', { max: PICTURE_LIMITS.perTenant });
      const r = await tx.query<PictureRow>(
        `INSERT INTO pictures (id, tenant_id, name, alt_text, content_type, width, height, size_bytes, sha256, blob_key, created_by, created_at, updated_at)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$12) RETURNING ${COLUMNS}`,
        [id, input.tenantId, name, cleanAlt(input.altText), p.contentType, p.width, p.height, p.bytes.length, sha256, blob.key, input.userId, input.at]);
      await audit(tx, { tenantId: input.tenantId, action: 'picture.added', decision: 'accepted', actorType: 'user', actorUserId: input.userId, subjectType: 'picture', subjectId: id, at: input.at, detail: { bytes: p.bytes.length } });
      return view(r.rows[0]!, 0);
    });
  } catch (err) {
    await blobStore.delete({ key: blob.key }).catch(() => {});
    throw err;
  }
}

const view = (r: PictureRow, usedIn: number): PictureView => ({
  id: r.id, name: r.name, altText: r.altText, contentType: r.contentType, width: r.width, height: r.height,
  sizeBytes: r.sizeBytes, sha256: r.sha256, createdAt: r.createdAt.toISOString(), usedIn,
});

const like = (q: string): string => `%${q.replace(/[\\%_]/g, (c) => `\\${c}`)}%`;

export async function listPictures(
  tx: Tx, tenantId: string, opts: { q: string; offset: number; limit: number },
): Promise<{ pictures: PictureView[]; total: number }> {
  const filter = `tenant_id = $1 AND deleted_at IS NULL AND ($2 = '%%' OR name ILIKE $2 OR alt_text ILIKE $2)`;
  const total = Number((await tx.query<{ n: string }>(`SELECT count(*)::text AS n FROM pictures WHERE ${filter}`, [tenantId, like(opts.q)])).rows[0]!.n);
  const r = await tx.query<PictureRow>(
    `SELECT ${COLUMNS} FROM pictures WHERE ${filter} ORDER BY created_at DESC, id DESC LIMIT $3 OFFSET $4`, [tenantId, like(opts.q), opts.limit, opts.offset]);
  const used = await usage(tx, tenantId);
  return { pictures: r.rows.map((p) => view(p, used.get(p.id) ?? 0)), total };
}

/** In how many places each picture is used. */
async function usage(tx: Tx, tenantId: string): Promise<Map<string, number>> {
  const r = await tx.query<{ picture: string; n: string }>(
    `SELECT picture::uuid::text AS picture, count(DISTINCT holder)::text AS n FROM (${HOLDERS}) h GROUP BY 1`, [tenantId]);
  return new Map(r.rows.map((x) => [x.picture, Number(x.n)]));
}

export type PictureUse = { kind: 'broadcast' | 'template' | 'form' | 'brand'; id: string; title: string; status: string | null };
const USES_SHOWN = 50;

export async function pictureUses(tx: Tx, tenantId: string, id: string): Promise<{ uses: PictureUse[]; total: number }> {
  const r = await tx.query<PictureUse & { total: string }>(
    `SELECT kind, holder AS id, title, status, count(*) OVER ()::text AS total
       FROM (SELECT DISTINCT kind, holder, title, status, at FROM (${HOLDERS}) h WHERE picture::uuid = $2::uuid) d
      ORDER BY at DESC, holder LIMIT ${USES_SHOWN}`, [tenantId, id]);
  return { uses: r.rows.map(({ kind, id: holder, title, status }) => ({ kind, id: holder, title, status })), total: Number(r.rows[0]?.total ?? 0) };
}

/** A picture of this account. Hidden ones are included: a message that already carries one may keep it. */
export async function findPicture(tx: Tx, tenantId: string, id: string): Promise<PictureRow | null> {
  return (await tx.query<PictureRow>(`SELECT ${COLUMNS} FROM pictures WHERE tenant_id = $1 AND id = $2`, [tenantId, id])).rows[0] ?? null;
}

/**
 * The pictures of a design, by id. `hold` keeps each one from being deleted until this transaction ends, so a picture
 * removed at the same moment is either seen as used, or refused here.
 */
export async function findPictures(tx: Tx, tenantId: string, ids: readonly string[], hold = false): Promise<Map<string, PictureRow>> {
  if (ids.length === 0) return new Map();
  if (hold) await lockPictures(tx, ids, 'shared');
  const r = await tx.query<PictureRow>(
    `SELECT ${COLUMNS} FROM pictures WHERE tenant_id = $1 AND id = ANY($2::uuid[]) ORDER BY id`, [tenantId, ids]);
  return new Map(r.rows.map((x) => [x.id, x]));
}

export async function readPicture(tx: Tx, tenantId: string, id: string): Promise<{ picture: PictureView; uses: PictureUse[]; usesTotal: number } | null> {
  const p = await findPicture(tx, tenantId, id);
  if (!p || p.deletedAt !== null) return null;
  const { uses, total } = await pictureUses(tx, tenantId, id);
  return { picture: view(p, total), uses, usesTotal: total };
}

/** The library's own words for a picture. Messages keep the text they were written with. */
export async function updatePicture(
  tx: Tx, input: { tenantId: string; userId: string; id: string; name?: unknown; altText?: unknown; at: Date },
): Promise<PictureView> {
  const p = await findPicture(tx, input.tenantId, input.id);
  if (!p || p.deletedAt !== null) throw new PictureError(404, 'picture_not_found');
  const name = input.name === undefined ? p.name : cleanLine(input.name, 120);
  if (name === '') throw new PictureError(400, 'picture_name');
  const alt = input.altText === undefined ? p.altText : cleanAlt(input.altText);
  const r = await tx.query<PictureRow>(
    `UPDATE pictures SET name = $3, alt_text = $4, updated_at = $5 WHERE tenant_id = $1 AND id = $2 RETURNING ${COLUMNS}`,
    [input.tenantId, input.id, name, alt, input.at]);
  await audit(tx, { tenantId: input.tenantId, action: 'picture.changed', decision: 'accepted', actorType: 'user', actorUserId: input.userId, subjectType: 'picture', subjectId: input.id, at: input.at, detail: {} });
  return view(r.rows[0]!, (await pictureUses(tx, input.tenantId, input.id)).total);
}

/** Returns the blob to delete once the transaction has committed, or `null` when a message still needs the picture. */
export async function removePicture(
  tx: Tx, input: { tenantId: string; userId: string; id: string; at: Date },
): Promise<{ kept: boolean; blobKey: string | null }> {
  await lockPictures(tx, [input.id], 'exclusive');
  const p = await findPicture(tx, input.tenantId, input.id);
  if (!p || p.deletedAt !== null) throw new PictureError(404, 'picture_not_found');
  // The logo is the brand's, not a message's: removing the picture takes it off the brand, and messages keep theirs.
  await tx.query(`UPDATE brand_styles SET logo_picture_id = NULL, updated_at = $3 WHERE tenant_id = $1 AND logo_picture_id = $2`, [input.tenantId, input.id, input.at]);
  const { total } = await pictureUses(tx, input.tenantId, input.id);
  const kept = total > 0;
  if (kept) await tx.query(`UPDATE pictures SET deleted_at = $3, updated_at = $3 WHERE tenant_id = $1 AND id = $2`, [input.tenantId, input.id, input.at]);
  else await tx.query(`DELETE FROM pictures WHERE tenant_id = $1 AND id = $2`, [input.tenantId, input.id]);
  await audit(tx, { tenantId: input.tenantId, action: 'picture.removed', decision: 'accepted', actorType: 'user', actorUserId: input.userId, subjectType: 'picture', subjectId: input.id, at: input.at, detail: { stillUsedIn: total } });
  return { kept, blobKey: kept ? null : p.blobKey };
}

/**
 * The sweep behind `removePicture`: a hidden picture that nothing has carried for `HIDDEN_PICTURE_DAYS` is deleted, row and
 * bytes. Each picture is locked before it is counted again, so a message saved at the same moment keeps its picture.
 */
export async function purgeHiddenPictures(tx: Tx, tenantId: string, at: Date): Promise<string[]> {
  const cutoff = new Date(at.getTime() - HIDDEN_PICTURE_DAYS * 24 * 60 * 60_000);
  const unused = `NOT EXISTS (SELECT 1 FROM (${HOLDERS}) h WHERE h.picture::uuid = pictures.id)`;
  const ids = (await tx.query<{ id: string }>(
    `SELECT id FROM pictures WHERE tenant_id = $1 AND deleted_at < $2 AND ${unused} ORDER BY id LIMIT 200`, [tenantId, cutoff])).rows.map((r) => r.id);
  if (ids.length === 0) return [];
  await lockPictures(tx, ids, 'exclusive');
  return (await tx.query<{ blob_key: string }>(
    `DELETE FROM pictures WHERE tenant_id = $1 AND id = ANY($2::uuid[]) AND ${unused} RETURNING blob_key`, [tenantId, ids])).rows.map((r) => r.blob_key);
}

/** One account after another, one failing account never stopping the rest. Bytes go after the commit. */
export async function purgeHiddenPicturesAllTenants(
  db: Db, blobStore: BlobStorePort, at: Date, onError: (tenantId: string, err: unknown) => void,
): Promise<number> {
  const tenants = await db.withSystem(async (tx) => (await tx.query<{ id: string }>(`SELECT id FROM tenants ORDER BY created_at`)).rows.map((r) => r.id));
  let purged = 0;
  for (const tenantId of tenants) {
    try {
      for (let more = true; more;) {
        const keys = await db.withTenant(tenantId, (tx) => purgeHiddenPictures(tx, tenantId, at));
        for (const key of keys) await blobStore.delete({ key }).catch((err: unknown) => onError(tenantId, err));
        purged += keys.length; more = keys.length > 0;
      }
    } catch (err) { onError(tenantId, err); }
  }
  return purged;
}

/** A picture of an approved message is gone, or its bytes are not the approved ones. Final: trying again cannot help. */
export class PictureMissing extends AppError {
  constructor(pictureId: string, why: 'row' | 'bytes' | 'changed') { super('picture_missing', `picture ${pictureId} of an approved message cannot be sent: ${why}`, { pictureId, why }); }
}

export type MessagePicture = { contentType: string; content: Buffer };

/**
 * The bytes of every picture in a design, checked against the digest the owner approved. Throws `PictureMissing` when
 * one is gone or different: a message that is not what was approved must not leave. A store that does not answer throws its own
 * error, and the job tries again.
 */
export async function loadMessagePictures(tx: Tx, blobStore: BlobStorePort, tenantId: string, design: EmailDesign | null): Promise<Map<string, MessagePicture>> {
  const out = new Map<string, MessagePicture>();
  if (!design) return out;
  const refs = picturesOf(design);
  const rows = await findPictures(tx, tenantId, refs.map((r) => r.pictureId));
  for (const ref of refs) {
    const row = rows.get(ref.pictureId);
    if (!row) throw new PictureMissing(ref.pictureId, 'row');
    const content = await blobStore.get({ key: row.blobKey }).catch((err: unknown) => { throw err instanceof NotFoundError ? new PictureMissing(ref.pictureId, 'bytes') : err; });
    if (createHash('sha256').update(content).digest('hex') !== ref.sha256) throw new PictureMissing(ref.pictureId, 'changed');
    out.set(ref.pictureId, { contentType: row.contentType, content });
  }
  return out;
}
