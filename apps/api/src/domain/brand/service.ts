/**
 * apps/api/src/domain/brand/service.ts — the owner's look: colours, letter style, the line at the top, the logo.
 *
 * A brand is COPIED into a design when a message is started, and again when the owner asks for it on an existing one. It
 * is never read at send time: changing the brand cannot change a message that was already approved.
 */
import type { Tx } from '../../db/pool.ts';
import { AppError } from '../../lib/errors.ts';
import { audit } from '../audit/log.ts';
import { parseDesign, type EmailDesign, type PictureFacts } from '../design/model.ts';
import { findPicture, pictureFacts, PictureError } from '../pictures/service.ts';

export type Brand = Pick<EmailDesign, 'palette' | 'accent' | 'font' | 'masthead'> & { logo: PictureFacts | null };
export class BrandError extends AppError {
  readonly status = 400;
  constructor(detail: Record<string, unknown>) { super('brand_invalid', 'brand_invalid', detail); }
}
const PLAIN: Brand = { palette: 'navy', accent: null, font: 'modern', masthead: true, logo: null };

/** `saved` is false until the owner chose a look; then the values are what a new message starts with anyway. */
export async function readBrand(tx: Tx, tenantId: string): Promise<{ brand: Brand; saved: boolean }> {
  const r = await tx.query<{ palette: Brand['palette']; accent: string | null; font: Brand['font']; masthead: boolean; logo_picture_id: string | null }>(
    `SELECT palette, accent, font, masthead, logo_picture_id FROM brand_styles WHERE tenant_id = $1`, [tenantId]);
  const b = r.rows[0];
  if (!b) return { brand: PLAIN, saved: false };
  const logo = b.logo_picture_id === null ? null : await findPicture(tx, tenantId, b.logo_picture_id);
  return { brand: { palette: b.palette, accent: b.accent, font: b.font, masthead: b.masthead, logo: logo ? pictureFacts(logo) : null }, saved: true };
}

export async function saveBrand(
  tx: Tx, input: { tenantId: string; userId: string; palette: unknown; accent: unknown; font: unknown; masthead: unknown; logoPictureId: unknown; at: Date },
): Promise<Brand> {
  // The same check every design goes through, so a brand can hold nothing a design could not.
  const probe = parseDesign({ version: 1, palette: input.palette, accent: input.accent, font: input.font, masthead: input.masthead, blocks: [{ type: 'divider' }] });
  if (!probe.ok) throw new BrandError({ field: probe.error.path });
  const { palette, accent, font, masthead } = probe.design;
  let logo: PictureFacts | null = null;
  if (input.logoPictureId !== null && input.logoPictureId !== undefined) {
    const row = typeof input.logoPictureId === 'string' && /^[0-9a-f-]{36}$/i.test(input.logoPictureId) ? await findPicture(tx, input.tenantId, input.logoPictureId) : null;
    if (!row || row.deletedAt !== null) throw new PictureError(404, 'picture_not_found');
    logo = pictureFacts(row);
  }
  await tx.query(
    `INSERT INTO brand_styles (tenant_id, palette, accent, font, masthead, logo_picture_id, updated_at) VALUES ($1,$2,$3,$4,$5,$6,$7)
     ON CONFLICT (tenant_id) DO UPDATE SET palette = EXCLUDED.palette, accent = EXCLUDED.accent, font = EXCLUDED.font,
       masthead = EXCLUDED.masthead, logo_picture_id = EXCLUDED.logo_picture_id, updated_at = EXCLUDED.updated_at`,
    [input.tenantId, palette, accent, font, masthead, logo?.pictureId ?? null, input.at]);
  await audit(tx, { tenantId: input.tenantId, action: 'brand.changed', decision: 'accepted', actorType: 'user', actorUserId: input.userId, subjectType: 'tenant', subjectId: input.tenantId, at: input.at, detail: { palette, logo: logo !== null } });
  return { palette, accent, font, masthead, logo };
}

export function withBrand(d: EmailDesign, b: Brand): EmailDesign {
  const { logo: _own, ...rest } = d;
  return { ...rest, palette: b.palette, accent: b.accent, font: b.font, masthead: b.masthead, ...(b.logo ? { logo: b.logo } : {}) };
}
