/**
 * apps/api/src/domain/preferences/config.ts: what the owner offers readers to choose. Kept in
 * `tenants.settings.preferences`, so it travels with the tenant row the footer and the send job already read.
 */
import type { Tx } from '../../db/pool.ts';
import { audit } from '../audit/log.ts';
import { AppError } from '../../lib/errors.ts';
import type { TenantRow } from '../tenant/resolveAddress.ts';

import { holdsLeaveWord } from './leaving.ts';

export const MAX_TOPICS = 8;
export const NAME_MAX = 40;
export const ABOUT_MAX = 120;
export const PAUSE_DAYS = 30;

export type Topic = { groupId: string; name: string; about: string };
export type PreferenceConfig = { enabled: boolean; pause: boolean; topicsOnly: boolean; topics: Topic[] };
export const OFF: PreferenceConfig = { enabled: false, pause: false, topicsOnly: false, topics: [] };

export type ConfigCode = 'topics_invalid' | 'topics_too_many' | 'topic_name' | 'topic_about' | 'topic_leave_word' | 'topic_group' | 'topic_twice' | 'topics_required';
export class PreferenceError extends AppError {
  readonly status = 400;
  constructor(code: ConfigCode, detail: Record<string, unknown> = {}) { super(code, code, detail); }
}

export function readConfig(tenant: Pick<TenantRow, 'settings'>): PreferenceConfig {
  const v = tenant.settings['preferences'] as Partial<PreferenceConfig> | undefined;
  if (!v || typeof v !== 'object') return OFF;
  return { enabled: v.enabled === true, pause: v.pause === true, topicsOnly: v.topicsOnly === true, topics: Array.isArray(v.topics) ? v.topics : [] };
}

/** A line of reader mail: one line, and nothing a mail filter or a reader could take for a link, an address or a number to call. */
function line(raw: unknown, max: number, code: ConfigCode, required: boolean, index: number): string {
  if (typeof raw !== 'string') throw new PreferenceError(code, { index });
  const v = raw.normalize('NFKC').replace(/[\p{Cc}\p{Cf}]/gu, ' ').replace(/\s+/g, ' ').trim();
  if (v.length > max || (required && v === '')) throw new PreferenceError(code, { index });
  if (/[@<>]|https?:|www\.|[a-z0-9]\.[a-z]{2,}(\b|\/)|\d[\d -]{6,}\d/i.test(v)) throw new PreferenceError(code, { index });
  // A reader who quotes our list back must not be read as asking to leave.
  if (holdsLeaveWord(v)) throw new PreferenceError('topic_leave_word', { index });
  return v;
}

/** The owner's own texts that the preference mails carry: subtracted from a reply before it is read. */
export const sentTexts = (tenant: Pick<TenantRow, 'settings'>): string[] => readConfig(tenant).topics.flatMap((t) => [t.name, t.about]);

/** The groups a topic may be: the owner's own saved, ordinary (no rule), not archived. */
export async function eligibleGroups(tx: Tx, tenantId: string): Promise<{ id: string; name: string; members: number }[]> {
  const r = await tx.query<{ id: string; name: string; members: string }>(
    `SELECT g.id, g.name::text AS name, (SELECT count(*) FROM group_members m WHERE m.tenant_id = g.tenant_id AND m.group_id = g.id)::text AS members
       FROM groups g WHERE g.tenant_id = $1 AND g.rule IS NULL AND g.archived_at IS NULL AND g.owner_saved_at IS NOT NULL ORDER BY g.name`, [tenantId]);
  return r.rows.map((x) => ({ id: x.id, name: x.name, members: Number(x.members) }));
}

export async function parseConfig(tx: Tx, tenantId: string, raw: Record<string, unknown>): Promise<PreferenceConfig> {
  const topics = raw['topics'];
  if (!Array.isArray(topics) || typeof raw['enabled'] !== 'boolean') throw new PreferenceError('topics_invalid');
  if (topics.length > MAX_TOPICS) throw new PreferenceError('topics_too_many');
  const groups = new Set((await eligibleGroups(tx, tenantId)).map((g) => g.id));
  const seen = new Set<string>();
  const out = topics.map((t: unknown, i): Topic => {
    const x = (t ?? {}) as Record<string, unknown>;
    const groupId = typeof x['groupId'] === 'string' ? x['groupId'].toLowerCase() : '';
    if (!groups.has(groupId)) throw new PreferenceError('topic_group', { index: i });
    if (seen.has(groupId)) throw new PreferenceError('topic_twice', { index: i });
    seen.add(groupId);
    return { groupId, name: line(x['name'], NAME_MAX, 'topic_name', true, i), about: line(x['about'] ?? '', ABOUT_MAX, 'topic_about', false, i) };
  });
  if (raw['enabled'] === true && out.length === 0) throw new PreferenceError('topics_required');
  return { enabled: raw['enabled'] === true, pause: raw['pause'] === true, topicsOnly: raw['topicsOnly'] === true, topics: out };
}

export async function saveConfig(tx: Tx, input: { tenantId: string; userId: string; config: PreferenceConfig; at: Date }): Promise<void> {
  await tx.query(`UPDATE tenants SET settings = settings || jsonb_build_object('preferences', $2::jsonb) WHERE id = $1`,
    [input.tenantId, JSON.stringify(input.config)]);
  await audit(tx, {
    tenantId: input.tenantId, action: 'preference.settings_changed', decision: 'accepted', actorType: 'user', actorUserId: input.userId, at: input.at,
    detail: { enabled: input.config.enabled, pause: input.config.pause, topicsOnly: input.config.topicsOnly, topics: input.config.topics },
  });
}
