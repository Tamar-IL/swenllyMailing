/**
 * apps/api/src/domain/dashboard/notices.ts — the bell: the home screen's own alerts, reachable from anywhere, with what is new.
 *
 * There is one source of alerts (`home.ts` `readActionStrip`) and this file only adds "have you seen it". An alert carries the
 * moment of its latest event; a person's `notice_seen` row keeps, for each kind, the latest moment they were SHOWN. The browser
 * sends back what it displayed, so an event that arrives while the bell is open stays unread.
 */
import type { Tx } from '../../db/pool.ts';
import { forRole, readActionStrip, type ActionStripCard } from './home.ts';

export type Notice = ActionStripCard & { unread: boolean };
export type Notices = { items: Notice[]; unread: number };
type Who = { tenantId: string; userId: string; role: 'owner' | 'member' };

export async function readNotices(tx: Tx, who: Who, now: Date): Promise<Notices> {
  const cards = forRole(await readActionStrip(tx, now), who.role);
  const r = await tx.query<{ seen: Record<string, string> }>(`SELECT seen FROM notice_seen WHERE tenant_id = $1 AND user_id = $2`, [who.tenantId, who.userId]);
  const seen = r.rows[0]?.seen ?? {};
  const items = cards.map((c) => ({ ...c, unread: !(typeof seen[c.kind] === 'string' && Date.parse(seen[c.kind]!) >= Date.parse(c.latestAt)) }));
  return { items, unread: items.filter((i) => i.unread).length };
}

/** `shown`: kind to the `latestAt` the browser displayed. Only kinds that exist now are kept, and never a moment ahead of the real one. */
export async function markNoticesSeen(tx: Tx, who: Who, shown: Record<string, unknown>, now: Date): Promise<Notices> {
  const cards = forRole(await readActionStrip(tx, now), who.role);
  const seen: Record<string, string> = {};
  for (const c of cards) {
    const at = typeof shown[c.kind] === 'string' ? Date.parse(shown[c.kind] as string) : NaN;
    if (!Number.isNaN(at)) seen[c.kind] = new Date(Math.min(at, Date.parse(c.latestAt))).toISOString();
  }
  await tx.query(
    `INSERT INTO notice_seen (tenant_id, user_id, seen, updated_at) VALUES ($1, $2, $3::jsonb, $4)
     ON CONFLICT (tenant_id, user_id) DO UPDATE SET seen = notice_seen.seen || excluded.seen, updated_at = excluded.updated_at`,
    [who.tenantId, who.userId, JSON.stringify(seen), now]);
  return readNotices(tx, who, now);
}
