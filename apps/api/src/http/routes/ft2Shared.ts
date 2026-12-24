/**
 * apps/api/src/http/routes/ft2Shared.ts — what the FT-2 Phase 2 route files (groups, templates,
 * test sends, the broadcast audience and send lock) share.
 */
import type { Ctx } from '../kernel.ts';
import { HttpError, notFound } from '../kernel.ts';
import type { Tx } from '../../db/pool.ts';
import { AudienceError } from '../../domain/broadcast/audience.ts';
import { AutomationError } from '../../domain/automations/service.ts';
import { CampaignError } from '../../domain/broadcast/campaigns.ts';
import { DesignRefused } from '../../domain/design/service.ts';
import { UnfinishedRefused } from '../../domain/design/unfinished.ts';
import { BrandError } from '../../domain/brand/service.ts';
import { PictureError } from '../../domain/pictures/service.ts';
import { GroupError } from '../../domain/groups/service.ts';
import { TemplateError } from '../../domain/templates/service.ts';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** A malformed id is a 404 like an unknown one: nothing about the shape of ids is worth a distinct answer. */
export const idParam = (ctx: Ctx, what: string, name = 'id'): string => {
  const v = ctx.params[name] ?? '';
  if (!UUID.test(v)) throw notFound(what);
  return v.toLowerCase();   // one id, one spelling: ids are also compared as text (a design's pictures)
};

export const isUuid = (v: unknown): v is string => typeof v === 'string' && UUID.test(v);

/** Every new commit route is the owner's: a `member` role is refused up front, before any lookup. */
export function requireOwner(ctx: Ctx): void {
  if (ctx.principal.role !== 'owner') throw new HttpError(403, 'owner_only', 'only the account owner can do this');
}

/** A domain refusal as the HTTP error the contract names. Anything else is not ours to map. */
export function toHttp(err: unknown): HttpError | null {
  if (err instanceof GroupError || err instanceof TemplateError || err instanceof DesignRefused || err instanceof UnfinishedRefused || err instanceof AutomationError || err instanceof PictureError || err instanceof BrandError || err instanceof CampaignError) return new HttpError(err.status, err.code, err.code, { ...err.detail });
  if (err instanceof AudienceError) {
    const status = err.code === 'audience_group_not_found' ? 404 : err.code === 'audience_invalid' ? 400 : 409;
    return new HttpError(status, err.code, err.code);
  }
  return null;
}

/**
 * Run `fn` in the tenant transaction. A DOMAIN REFUSAL (a thrown `GroupError`/`TemplateError`/
 * `AudienceError`) is caught INSIDE the transaction so the audit row the domain wrote for it
 * commits, and is re-thrown as its HTTP error AFTER the commit. (Throwing out of `ctx.tenant`
 * would roll the audit row back with everything else: a refusal that erases its own evidence.)
 * Every refusal in the modules above is raised before any data write, so nothing partial commits.
 */
export async function withRefusals<T>(ctx: Ctx, fn: (tx: Tx) => Promise<T>): Promise<T> {
  let refusal: HttpError | null = null;
  const out = await ctx.tenant(async (tx) => {
    try { return await fn(tx); } catch (err) {
      const http = toHttp(err);
      if (!http) throw err;
      refusal = http;
      return undefined as T;
    }
  });
  if (refusal) throw refusal;
  return out;
}
