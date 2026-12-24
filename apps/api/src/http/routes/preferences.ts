/**
 * apps/api/src/http/routes/preferences.ts: the owner's screen of the preference centre, and one person's answers.
 *
 * The preview is the real mail, built by the template the send job uses, from a configuration that need not be saved.
 */
import type { Ctx, DashboardRoute } from '../kernel.ts';
import { HttpError, notFound } from '../kernel.ts';
import type { Tx } from '../../db/pool.ts';
import { findTenantById } from '../../domain/tenant/resolveAddress.ts';
import { inboundAddress } from '../../domain/tenant/senderIdentity.ts';
import { renderTemplate } from '../../domain/mail/templates.ts';
import { eligibleGroups, MAX_TOPICS, parseConfig, PAUSE_DAYS, PreferenceError, readConfig, saveConfig, type PreferenceConfig } from '../../domain/preferences/config.ts';
import { stateFor, stats } from '../../domain/preferences/service.ts';
import { idParam, requireOwner } from './ft2Shared.ts';

const tenantOf = async (ctx: Ctx, tx: Tx) => {
  const t = await findTenantById(tx, ctx.principal.tenantId);
  if (!t) throw notFound('tenant');
  return t;
};

async function parsed(ctx: Ctx, tx: Tx): Promise<PreferenceConfig> {
  try { return await parseConfig(tx, ctx.principal.tenantId, ctx.body); } catch (err) {
    if (err instanceof PreferenceError) throw new HttpError(err.status, err.code, err.code, { ...err.detail });
    throw err;
  }
}

async function screen(ctx: Ctx, tx: Tx) {
  const tenant = await tenantOf(ctx, tx);
  return {
    config: readConfig(tenant), groups: await eligibleGroups(tx, tenant.id), stats: await stats(tx, tenant.id, ctx.now),
    address: inboundAddress(tenant.slug, ctx.deps.compose.platformMailDomain, { kind: 'prefs', token: null }),
    limits: { topics: MAX_TOPICS, pauseDays: PAUSE_DAYS },
  };
}

export const PREFERENCE_ROUTES: readonly DashboardRoute[] = [
  {
    method: 'GET', url: '/api/preferences', auth: 'session', capability: 'read',
    handler: async (ctx) => ctx.tenant((tx) => screen(ctx, tx)),
  },
  {
    method: 'POST', url: '/api/preferences/preview', auth: 'session', capability: 'owner_commit',
    review: { none: 'read-only preview of the mail; commits nothing' },
    handler: async (ctx) => { requireOwner(ctx); return ctx.tenant(async (tx) => {
      const tenant = await tenantOf(ctx, tx);
      const config = await parsed(ctx, tx);
      // As a reader who has answered nothing and is in none of the groups would see it.
      const state = stateFor(config, config.topics, null, new Set(), ctx.now);
      return { mail: renderTemplate('preference_menu', { ownerName: tenant.displayName, ownerContact: tenant.ownerEmail, at: ctx.now, preferences: state }) };
    }); },
  },
  {
    method: 'POST', url: '/api/preferences', auth: 'session', capability: 'owner_commit',
    review: { none: 'what readers may choose; adds no recipient and sends nothing' },
    handler: async (ctx) => {
      requireOwner(ctx);
      return ctx.tenant(async (tx) => {
        await saveConfig(tx, { tenantId: ctx.principal.tenantId, userId: ctx.principal.user.id, config: await parsed(ctx, tx), at: ctx.now });
        return screen(ctx, tx);
      });
    },
  },
  {
    method: 'GET', url: '/api/subscribers/:id/preferences', auth: 'session', capability: 'read', resourceParam: 'id', resource: 'subscriber',
    handler: async (ctx) => {
      const id = idParam(ctx, 'subscriber');
      return ctx.tenant(async (tx) => {
        const s = await tx.query(`SELECT 1 FROM subscribers WHERE tenant_id = $1 AND id = $2`, [ctx.principal.tenantId, id]);
        if ((s.rowCount ?? 0) === 0) throw notFound('subscriber');
        const topics = readConfig(await tenantOf(ctx, tx)).topics;
        const r = await tx.query<{ at: Date; picked: string[]; offered: string[]; general: boolean; paused_until: Date | null; their_words: string }>(
          `SELECT at, picked::text[] AS picked, offered::text[] AS offered, general, paused_until, their_words FROM preference_changes
            WHERE tenant_id = $1 AND subscriber_id = $2 ORDER BY seq DESC LIMIT 20`, [ctx.principal.tenantId, id]);
        const name = (g: string) => topics.find((t) => t.groupId === g)?.name ?? null;
        return {
          changes: r.rows.map((x) => ({
            at: x.at.toISOString(), words: x.their_words, general: x.general, pausedUntil: x.paused_until?.toISOString() ?? null,
            picked: x.picked.map(name).filter((v): v is string => v !== null),
          })),
        };
      });
    },
  },
];
