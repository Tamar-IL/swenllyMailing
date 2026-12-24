/** apps/api/src/domain/webhooks/events.ts — what can be reported, and what a report says. The same names are in migration 0406's CHECK. */
import type { Tx } from '../../db/pool.ts';
import { readMailing } from '../publicapi/mailings.ts';
import { readPerson } from '../publicapi/people.ts';

export const WEBHOOK_EVENTS = ['subscriber.joined', 'subscriber.unsubscribed', 'subscriber.bounced', 'subscriber.complained', 'mailing.finished'] as const;
export type WebhookEvent = (typeof WEBHOOK_EVENTS)[number];

export type WebhookBody = { id: string; type: WebhookEvent; occurred_at: string; test: boolean; data: Record<string, unknown> };

const SAMPLE_ID = '00000000-0000-4000-8000-000000000000';
const sample = (type: WebhookEvent): Record<string, unknown> => (type === 'mailing.finished'
  ? { mailing: { id: SAMPLE_ID, subject: 'Example', numbers: { sent: 100, bounced: 1, complained: 0 } } }
  : { subscriber: { id: SAMPLE_ID, email: 'example@example.com', name: null, status: type === 'subscriber.joined' ? 'active' : type === 'subscriber.bounced' ? 'bounced' : 'unsubscribed' } });

/**
 * Read when the message is built, not when the event happened: the log holds no address, and somebody deleted in between is not
 * sent. `null` = there is nobody left to tell about. The fields are the ones on the owner's own list and report, and no more.
 */
export async function buildBody(tx: Tx, tenantId: string, d: { id: string; type: WebhookEvent; subjectId: string | null; at: Date; isTest: boolean }): Promise<WebhookBody | null> {
  const base = { id: d.id, type: d.type, occurred_at: d.at.toISOString(), test: d.isTest };
  if (d.isTest) return { ...base, data: sample(d.type) };
  if (d.subjectId === null) return null;
  if (d.type === 'mailing.finished') {
    const m = await readMailing(tx, tenantId, d.subjectId);
    return m && { ...base, data: { mailing: { id: m.id, subject: m.subject, numbers: { sent: m.results?.sent ?? 0, bounced: m.results?.bounced ?? 0, complained: m.results?.complained ?? 0 } } } };
  }
  const p = await readPerson(tx, tenantId, d.subjectId);
  return p && { ...base, data: { subscriber: { id: p.id, email: p.email, name: p.name, status: p.status.toLowerCase() } } };
}
