/** apps/api/src/domain/forms/page.ts: what a page needs beside the form itself: the owner's look and the kinds of the fields. */
import type { Tx } from '../../db/pool.ts';
import { readBrand, type Brand } from '../brand/service.ts';
import type { FieldKind } from '../people/values.ts';
import { fieldDefs } from '../people/fields.ts';
import type { FormContent } from './model.ts';
import type { PageLook } from './render.ts';

export type Surroundings = { brand: Brand; fieldKinds: ReadonlyMap<string, FieldKind> };
export async function surroundings(tx: Tx, tenantId: string): Promise<Surroundings> {
  const { brand } = await readBrand(tx, tenantId);
  return { brand, fieldKinds: new Map((await fieldDefs(tx, tenantId)).map((d) => [d.id, d.kind])) };
}

export const lookOf = (look: FormContent['look'], brand: Brand, logoSrc: string | null, pictureSrc: string | null = null): PageLook => ({
  palette: look.brand ? brand.palette : look.palette, accent: look.brand ? brand.accent : look.accent, font: look.brand ? brand.font : look.font,
  logoSrc: look.logo ? logoSrc : null, pictureSrc,
});
