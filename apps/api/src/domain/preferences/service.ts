/**
 * apps/api/src/domain/preferences/service.ts: the preference centre, by mail.
 *
 * A reader writes "העדפות" (or to the preferences address), gets a numbered list, and answers with numbers. Who may
 * change anything: the person themselves, from an address the mail system verified, while they are ACTIVE. Nobody is
 * ever brought back by this: an unknown or removed address gets exactly what it got before the feature existed.
 *
 * Holding people out of mail is `held.ts`. Group membership follows the answer, except for a group that a mailing
 * already approved is aimed at: that change waits (`preference_group_waits`) until the mailing has its list.
 */
import type { Tx } from '../../db/pool.ts';
import type { Queue } from '../../jobs/queue.ts';
import { audit } from '../audit/log.ts';
import { enqueueMail } from '../mail/send.ts';
import { wrap72 } from '../mail/templates.ts';
import { groupHeld } from '../groups/rules.ts';
import { findSubscriberByEmail } from '../subscribe/subscribe.ts';
import type { TenantRow } from '../tenant/resolveAddress.ts';
import type { Verdict } from '../../ports/types.ts';
import { mintToken } from '../../lib/ids.ts';
import { formatIsraeliDateTime } from '../../lib/hebrew.ts';
import { ownSentences, type PreferenceChange, type PreferenceState } from '../../i18n/preferences.he.ts';
import { PAUSE_DAYS, readConfig, type PreferenceConfig, type Topic } from './config.ts';
import { isAutomated, isForwarded, ownWords, parseAnswer, type Answer, type MailHeader } from './parse.ts';

/** Per person, in any 24 hours. Past them the mail is read and nothing is done. */
export const LIMITS = { menu: 3, help: 1, changes: 5 } as const;
/** An answer to a list older than this gets a fresh list instead. */
export const MENU_DAYS = 60;
const DAY = 86_400_000;
const WAIT_MS = 15 * 60_000;

export type Stored = { offered: string[]; picked: string[]; general: boolean; pausedUntil: Date | null };

/** The answer that holds: the latest one given since the person last joined. */
export async function currentAnswer(tx: Tx, tenantId: string, subscriberId: string): Promise<Stored | null> {
  const r = await tx.query<{ offered: string[]; picked: string[]; general: boolean; paused_until: Date | null }>(
    `SELECT p.offered::text[] AS offered, p.picked::text[] AS picked, p.general, p.paused_until FROM preference_changes p
       JOIN subscribers s ON s.tenant_id = p.tenant_id AND s.id = p.subscriber_id AND p.at >= s.activated_at
      WHERE p.tenant_id = $1 AND p.subscriber_id = $2 ORDER BY p.seq DESC LIMIT 1`, [tenantId, subscriberId]);
  const x = r.rows[0];
  return x ? { offered: x.offered, picked: x.picked, general: x.general, pausedUntil: x.paused_until } : null;
}

/** The topics whose group still is one a reader may be put in. */
async function liveTopics(tx: Tx, tenantId: string, config: PreferenceConfig): Promise<Topic[]> {
  const r = await tx.query<{ id: string }>(
    `SELECT id FROM groups WHERE tenant_id = $1 AND id = ANY($2::uuid[]) AND rule IS NULL AND archived_at IS NULL AND owner_saved_at IS NOT NULL`,
    [tenantId, config.topics.map((t) => t.groupId)]);
  const ok = new Set(r.rows.map((x) => x.id));
  return config.topics.filter((t) => ok.has(t.groupId));
}

/** The groups the person is in, counting a change that is still waiting. */
async function memberOf(tx: Tx, tenantId: string, subscriberId: string): Promise<Set<string>> {
  const r = await tx.query<{ group_id: string }>(
    `SELECT group_id FROM group_members m WHERE m.tenant_id = $1 AND m.subscriber_id = $2
        AND NOT EXISTS (SELECT 1 FROM preference_group_waits w WHERE w.tenant_id = m.tenant_id AND w.subscriber_id = m.subscriber_id AND w.group_id = m.group_id AND NOT w.wanted)
      UNION SELECT group_id FROM preference_group_waits WHERE tenant_id = $1 AND subscriber_id = $2 AND wanted`, [tenantId, subscriberId]);
  return new Set(r.rows.map((x) => x.group_id));
}

/** Does this person get this topic now? The same rule as `notChosenSql`, said for one person. */
const gets = (a: Stored | null, members: ReadonlySet<string>, id: string): boolean =>
  a === null ? members.has(id) : a.picked.includes(id) || (members.has(id) && !a.offered.includes(id) && a.general);

export function stateFor(
  config: PreferenceConfig, topics: readonly Topic[], answer: Stored | null, members: ReadonlySet<string>, at: Date,
): PreferenceState {
  const paused = answer?.pausedUntil && answer.pausedUntil > at ? formatIsraeliDateTime(answer.pausedUntil).date : null;
  return {
    topics: topics.map((t) => ({ name: t.name, about: t.about, on: gets(answer, members, t.groupId) })),
    general: answer?.general ?? true, pausedUntil: paused, pauseOffered: config.pause, topicsOnly: config.topicsOnly,
  };
}

/** Bring the person's groups in line with what they asked, as far as no approved mailing is in the way. Returns what still waits. */
export async function syncGroups(tx: Tx, tenantId: string, subscriberId: string, at: Date): Promise<number> {
  const waits = (await tx.query<{ group_id: string; wanted: boolean; active: boolean }>(
    `SELECT w.group_id, w.wanted, s.status = 'ACTIVE' AS active FROM preference_group_waits w
       JOIN subscribers s ON s.tenant_id = w.tenant_id AND s.id = w.subscriber_id
      WHERE w.tenant_id = $1 AND w.subscriber_id = $2 ORDER BY w.group_id FOR UPDATE OF w`, [tenantId, subscriberId])).rows;
  let left = 0;
  for (const w of waits) {
    const g = await tx.query(`SELECT 1 FROM groups WHERE tenant_id = $1 AND id = $2 AND rule IS NULL AND archived_at IS NULL AND owner_saved_at IS NOT NULL FOR UPDATE`, [tenantId, w.group_id]);
    if ((g.rowCount ?? 0) > 0 && (w.active || !w.wanted)) {
      if (await groupHeld(tx, tenantId, w.group_id)) { left++; continue; }
      if (w.wanted) {
        await tx.query(`INSERT INTO group_members (tenant_id, group_id, subscriber_id, source, added_at) VALUES ($1,$2,$3,'preference',$4) ON CONFLICT DO NOTHING`,
          [tenantId, w.group_id, subscriberId, at]);
      } else {
        await tx.query(`DELETE FROM group_members WHERE tenant_id = $1 AND group_id = $2 AND subscriber_id = $3`, [tenantId, w.group_id, subscriberId]);
      }
    }
    await tx.query(`DELETE FROM preference_group_waits WHERE tenant_id = $1 AND subscriber_id = $2 AND group_id = $3`, [tenantId, subscriberId, w.group_id]);
  }
  return left;
}

export async function syncAndWait(tx: Tx, queue: Queue, tenantId: string, subscriberId: string, at: Date): Promise<void> {
  if (await syncGroups(tx, tenantId, subscriberId, at) === 0) return;
  await queue.enqueue(tx, { kind: 'sync_preference_groups', tenantId, payload: { subscriberId }, delayMs: WAIT_MS,
    idempotencyKey: `prefs-groups:${subscriberId}:${Math.floor(at.getTime() / WAIT_MS)}` });
}

export type PreferenceInput = {
  tenant: TenantRow;
  /** From `+prefs-<token>@`: which list they are answering. */
  token: string | null;
  fromAddress: string;
  subject: string | null;
  body: string;
  headers: readonly MailHeader[];
  dmarc: Verdict;
  inboundMessageId: string | null;
  at: Date;
  /** A released quarantined message is not a verified one: it may change nothing. */
  released: boolean;
};

export type PreferenceOutcome = 'preferences_menu' | 'preferences_changed' | 'preferences_unclear' | 'preferences_ignored';

type Person = { id: string; email: string };
type Ctx = { tx: Tx; queue: Queue; input: PreferenceInput; config: PreferenceConfig; topics: Topic[]; person: Person };

const sentToday = async (c: Ctx, kind: 'menu' | 'help' | 'confirm'): Promise<number> => Number((await c.tx.query<{ n: string }>(
  `SELECT count(*)::text AS n FROM preference_mails WHERE tenant_id = $1 AND subscriber_id = $2 AND kind = $3 AND sent_at > $4`,
  [c.input.tenant.id, c.person.id, kind, new Date(c.input.at.getTime() - DAY)])).rows[0]!.n);

const note = (c: Ctx, action: 'preference.menu_sent' | 'preference.changed' | 'preference.unclear' | 'preference.ignored', decision: 'accepted' | 'noop' | 'denied', detail: Record<string, unknown>) =>
  audit(c.tx, { tenantId: c.input.tenant.id, action, decision, actorType: 'inbound', actorEmail: c.person.email, dmarcResult: c.input.dmarc,
    subscriberId: c.person.id, inboundMessageId: c.input.inboundMessageId, at: c.input.at, detail });

/** Write one of the three mails: a list (`menu`), "I did not understand" (`help`) or what changed (`confirm`). */
async function mail(c: Ctx, kind: 'menu' | 'help' | 'confirm', state: PreferenceState, change?: PreferenceChange): Promise<void> {
  const token = kind === 'confirm' || state.off ? null : mintToken();
  const row = await c.tx.query<{ id: string }>(
    `INSERT INTO preference_mails (tenant_id, subscriber_id, kind, token, items, sent_at) VALUES ($1,$2,$3,$4,$5::uuid[],$6) RETURNING id`,
    [c.input.tenant.id, c.person.id, kind, token, token === null ? null : c.topics.map((t) => t.groupId), c.input.at]);
  await enqueueMail(c.tx, c.queue, {
    templateId: kind === 'menu' ? 'preference_menu' : kind === 'help' ? 'preference_help' : 'preference_confirm',
    to: c.person.email, tenantId: c.input.tenant.id, replyTo: { kind: 'prefs', token }, at: c.input.at.toISOString(),
    params: { preferences: { ...state, ...(change ? { change } : {}) } }, auditSubscriberId: c.person.id,
  }, { idempotencyKey: `prefs:${row.rows[0]!.id}` });
}

async function sendMenu(c: Ctx): Promise<PreferenceOutcome> {
  if (await sentToday(c, 'menu') >= LIMITS.menu) {
    await note(c, 'preference.ignored', 'denied', { reason: 'menu_limit' });
    return 'preferences_ignored';
  }
  const answer = await currentAnswer(c.tx, c.input.tenant.id, c.person.id);
  await mail(c, 'menu', stateFor(c.config, c.topics, answer, await memberOf(c.tx, c.input.tenant.id, c.person.id), c.input.at));
  await note(c, 'preference.menu_sent', 'accepted', {});
  return 'preferences_menu';
}

/** One helpful answer a day; the rest of that day, silence. Nothing changes either way. */
async function help(c: Ctx, reason: string): Promise<PreferenceOutcome> {
  await note(c, 'preference.unclear', 'noop', { reason });
  if (await sentToday(c, 'help') >= LIMITS.help) return 'preferences_unclear';
  const answer = await currentAnswer(c.tx, c.input.tenant.id, c.person.id);
  await mail(c, 'help', stateFor(c.config, c.topics, answer, await memberOf(c.tx, c.input.tenant.id, c.person.id), c.input.at));
  return 'preferences_unclear';
}

async function apply(c: Ctx, items: readonly string[], answer: Exclude<Answer, { kind: 'unclear' | 'ask' }>): Promise<PreferenceOutcome> {
  const { tx, input, config } = c;
  const tenantId = input.tenant.id;
  if ((answer.kind === 'pause' || answer.kind === 'resume') && !config.pause) return help(c, 'pause_not_offered');
  // A topic that was on their list and is gone now: their numbers no longer say what they mean. A fresh list.
  const live = new Set(c.topics.map((t) => t.groupId));
  if (answer.kind === 'numbers' && items.some((id, i) => answer.numbers.includes(i + 1) && !live.has(id))) return sendMenu(c);

  const before = await currentAnswer(tx, tenantId, c.person.id);
  const members = await memberOf(tx, tenantId, c.person.id);
  const paused = before?.pausedUntil && before.pausedUntil > input.at ? before.pausedUntil : null;
  let offered = before?.offered ?? [];
  let picked = before?.picked ?? [];
  let general = before?.general ?? true;
  let until = paused;
  const asked = items.filter((id) => live.has(id));
  if (answer.kind === 'pause') until = new Date(input.at.getTime() + PAUSE_DAYS * DAY);
  else if (answer.kind === 'resume') until = null;
  else {
    const chosen = answer.kind === 'all' ? asked : answer.kind === 'none' ? [] : asked.filter((id) => answer.numbers.includes(items.indexOf(id) + 1));
    // "None" is about the topics; general updates stay as they were. With numbers, the general line is the last number.
    general = answer.kind === 'all' ? true : answer.kind === 'none' ? general : answer.numbers.includes(items.length + 1);
    offered = [...new Set([...offered, ...asked])];
    picked = [...picked.filter((id) => !asked.includes(id)), ...chosen];
  }

  const after: Stored = { offered, picked, general, pausedUntil: until };
  const name = new Map(c.topics.map((t) => [t.groupId, t.name]));
  const chooses = answer.kind !== 'pause' && answer.kind !== 'resume';
  const change: PreferenceChange = {
    added: chooses ? asked.filter((id) => picked.includes(id) && !gets(before, members, id)).map((id) => name.get(id)!) : [],
    removed: chooses ? asked.filter((id) => !picked.includes(id) && gets(before, members, id)).map((id) => name.get(id)!) : [],
    general: general === (before?.general ?? true) ? null : general ? 'on' : 'off',
    pause: answer.kind === 'pause' ? 'set' : answer.kind === 'resume' && paused !== null ? 'ended' : null,
  };
  const nothing = change.added.length + change.removed.length === 0 && change.general === null && change.pause === null;

  // The daily limit is on changes that ADD mail (and on answers that move nothing). One that only takes away is never dropped.
  const adds = change.added.length > 0 || change.general === 'on' || change.pause === 'ended';
  const recent = Number((await tx.query<{ n: string }>(`SELECT count(*)::text AS n FROM preference_changes WHERE tenant_id = $1 AND subscriber_id = $2 AND at > $3`,
    [tenantId, c.person.id, new Date(input.at.getTime() - DAY)])).rows[0]!.n);
  const narrows = change.removed.length > 0 || change.general === 'off' || change.pause === 'set'
    || (chooses && asked.some((id) => !picked.includes(id) && (!offered.includes(id) || (before?.picked ?? []).includes(id))));
  if (recent >= LIMITS.changes && (adds || !narrows)) {
    await note(c, 'preference.ignored', 'denied', { reason: 'change_limit' });
    return 'preferences_ignored';
  }

  // Evidence, like consent: what they wrote, from where, verified how. Written even when nothing moves: it is their answer.
  await tx.query(
    `INSERT INTO preference_changes (tenant_id, subscriber_id, at, offered, picked, general, paused_until, from_address, dmarc, inbound_message_id, their_words)
     VALUES ($1,$2,$3,$4::uuid[],$5::uuid[],$6,$7,$8::citext,$9::auth_verdict,$10,$11)`,
    [tenantId, c.person.id, input.at, offered, picked, general, until, input.fromAddress, input.dmarc, input.inboundMessageId,
     ownWords(input.body).slice(0, 500)]);

  if (chooses) {
    for (const id of asked) {
      const wanted = picked.includes(id);
      await tx.query(`INSERT INTO preference_group_waits (tenant_id, subscriber_id, group_id, wanted) VALUES ($1,$2,$3,$4)
                      ON CONFLICT (tenant_id, subscriber_id, group_id) DO UPDATE SET wanted = $4`, [tenantId, c.person.id, id, wanted]);
    }
    await syncAndWait(tx, c.queue, tenantId, c.person.id, input.at);
  }

  await note(c, 'preference.changed', nothing ? 'noop' : 'accepted', { added: change.added, removed: change.removed, general: change.general, pause: change.pause });
  if (await sentToday(c, 'confirm') < LIMITS.changes) {
    await mail(c, 'confirm', stateFor(config, c.topics, after, await memberOf(tx, tenantId, c.person.id), input.at), change);
  }
  return 'preferences_changed';
}

/**
 * A message about preferences. `null` = this is not somebody who may use them (or the feature is off): the caller does
 * with the message whatever it did before.
 */
export async function handlePreferences(tx: Tx, queue: Queue, input: PreferenceInput): Promise<PreferenceOutcome | null> {
  const config = readConfig(input.tenant);
  // Switched off with topics once set: what readers chose still holds, so whoever writes is told how to leave.
  if (input.released || (!config.enabled && config.topics.length === 0)) return null;
  const found = await findSubscriberByEmail(tx, input.tenant.id, input.fromAddress);
  if (!found || found.status !== 'ACTIVE') return null;
  // One answer at a time per person, so the daily limits hold against a burst.
  await tx.query(`SELECT 1 FROM subscribers WHERE tenant_id = $1 AND id = $2 FOR NO KEY UPDATE`, [input.tenant.id, found.id]);
  const c: Ctx = { tx, queue, input, config, topics: await liveTopics(tx, input.tenant.id, config), person: { id: found.id, email: found.email } };

  if (isAutomated(input.headers, input.fromAddress, input.subject)) {
    await note(c, 'preference.ignored', 'noop', { reason: 'automated' });
    return 'preferences_ignored';
  }
  if (!config.enabled) {
    if (await sentToday(c, 'help') >= LIMITS.help) return 'preferences_ignored';
    await mail(c, 'help', { ...stateFor(config, c.topics, null, new Set(), input.at), off: true });
    await note(c, 'preference.unclear', 'noop', { reason: 'switched_off' });
    return 'preferences_unclear';
  }
  if (input.token === null) return sendMenu(c);

  const menu = (await tx.query<{ subscriber_id: string; items: string[]; sent_at: Date }>(
    `SELECT subscriber_id, items::text[] AS items, sent_at FROM preference_mails WHERE tenant_id = $1 AND token = $2`,
    [input.tenant.id, input.token])).rows[0];
  // A token names a list, never the person writing (the rule of the removal address).
  if (menu && menu.subscriber_id !== found.id) {
    await note(c, 'preference.ignored', 'denied', { reason: 'token_sender_mismatch' });
    return 'preferences_ignored';
  }
  if (!menu || input.at.getTime() - menu.sent_at.getTime() > MENU_DAYS * DAY) return sendMenu(c);
  if (isForwarded(input.subject, input.body)) return help(c, 'forwarded');

  const state = stateFor(config, c.topics, await currentAnswer(tx, input.tenant.id, found.id), await memberOf(tx, input.tenant.id, found.id), input.at);
  const answer = parseAnswer(ownWords(input.body, ownSentences(input.tenant.displayName, state).map((t) => t.split('\n').flatMap((l) => wrap72(l)).join('\n'))), menu.items.length + 1);
  if (answer.kind === 'ask') return sendMenu(c);
  if (answer.kind === 'unclear') return help(c, 'unreadable');
  return apply(c, menu.items, answer);
}

export type PreferenceStats = { topics: Record<string, number>; answered: number; noGeneral: number; paused: number };

/** How many active people chose what. */
export async function stats(tx: Tx, tenantId: string, at: Date): Promise<PreferenceStats> {
  const latest = `SELECT DISTINCT ON (p.subscriber_id) p.picked, p.general, p.paused_until FROM preference_changes p
      JOIN subscribers s ON s.tenant_id = p.tenant_id AND s.id = p.subscriber_id AND p.at >= s.activated_at
     WHERE p.tenant_id = $1 AND s.status = 'ACTIVE' AND NOT s.is_test ORDER BY p.subscriber_id, p.seq DESC`;
  const all = (await tx.query<{ answered: string; no_general: string; paused: string }>(
    `SELECT count(*)::text AS answered, count(*) FILTER (WHERE NOT general)::text AS no_general, count(*) FILTER (WHERE paused_until > $2)::text AS paused
       FROM (${latest}) v`, [tenantId, at])).rows[0]!;
  const by = await tx.query<{ id: string; n: string }>(`SELECT t.id, count(*)::text AS n FROM (${latest}) v CROSS JOIN LATERAL unnest(v.picked) t(id) GROUP BY t.id`, [tenantId]);
  return { topics: Object.fromEntries(by.rows.map((x) => [x.id, Number(x.n)])), answered: Number(all.answered), noGeneral: Number(all.no_general), paused: Number(all.paused) };
}

/** What a form's mail named as coming back, and how far the reader's own answers had got when it was written. */
export type ComingBack = { seq: string; topics: { groupId: string; name: string }[] };

/** The topics a reader on the list had left out. */
export async function leftOut(tx: Tx, tenantId: string, subscriberId: string): Promise<Set<string>> {
  const answer = await currentAnswer(tx, tenantId, subscriberId);
  return new Set((answer?.offered ?? []).filter((id) => !answer!.picked.includes(id)));
}

const lastSeq = async (tx: Tx, tenantId: string, subscriberId: string): Promise<string> => (await tx.query<{ seq: string }>(
  `SELECT coalesce(max(seq), 0)::text AS seq FROM preference_changes WHERE tenant_id = $1 AND subscriber_id = $2`, [tenantId, subscriberId])).rows[0]!.seq;

/** At send time: of what was ticked, the topics this person had left out. `null`: the mail names none, so none can come back. */
export async function comingBack(tx: Tx, tenant: TenantRow, subscriberId: string, ticked: readonly string[]): Promise<ComingBack | null> {
  const out = await leftOut(tx, tenant.id, subscriberId);
  const topics = (await liveTopics(tx, tenant.id, readConfig(tenant))).filter((t) => ticked.includes(t.groupId) && out.has(t.groupId));
  return topics.length === 0 ? null : { seq: await lastSeq(tx, tenant.id, subscriberId), topics: topics.map((t) => ({ groupId: t.groupId, name: t.name })) };
}

/**
 * The reader said yes to a form's mail that NAMED topics they had left: an explicit, verified choice of those, and of nothing
 * else. A topic renamed or removed since, or any answer of the reader's own since, and it does not come back. Their break and
 * their general updates stay as they were.
 */
export async function chooseAgain(tx: Tx, input: {
  tenant: TenantRow; subscriberId: string; offer: ComingBack; fromAddress: string; dmarc: Verdict; inboundMessageId: string | null; words: string; at: Date;
}): Promise<void> {
  const tenantId = input.tenant.id;
  await tx.query(`SELECT 1 FROM subscribers WHERE tenant_id = $1 AND id = $2 FOR NO KEY UPDATE`, [tenantId, input.subscriberId]);
  const before = await currentAnswer(tx, tenantId, input.subscriberId);
  if (!before) return;
  const since = await tx.query(`SELECT 1 FROM preference_changes WHERE tenant_id = $1 AND subscriber_id = $2 AND seq > $3 AND NOT from_form LIMIT 1`,
    [tenantId, input.subscriberId, input.offer.seq]);
  if (since.rows.length > 0) return;
  const topics = await liveTopics(tx, tenantId, readConfig(input.tenant));
  const back = input.offer.topics
    .filter((n) => topics.some((t) => t.groupId === n.groupId && t.name === n.name) && before.offered.includes(n.groupId) && !before.picked.includes(n.groupId))
    .map((n) => n.groupId);
  if (back.length === 0) return;
  await tx.query(
    `INSERT INTO preference_changes (tenant_id, subscriber_id, at, offered, picked, general, paused_until, from_address, dmarc, inbound_message_id, their_words, from_form)
     VALUES ($1,$2,$3,$4::uuid[],$5::uuid[],$6,$7,$8::citext,$9::auth_verdict,$10,$11,true)`,
    [tenantId, input.subscriberId, input.at, before.offered, [...before.picked, ...back], before.general,
     before.pausedUntil && before.pausedUntil > input.at ? before.pausedUntil : null, input.fromAddress, input.dmarc, input.inboundMessageId, input.words.slice(0, 500)]);
  // A change still waiting for a mailing to leave must not take them out again.
  await tx.query(`UPDATE preference_group_waits SET wanted = true WHERE tenant_id = $1 AND subscriber_id = $2 AND group_id = ANY($3::uuid[])`, [tenantId, input.subscriberId, back]);
  await audit(tx, { tenantId, action: 'preference.changed', decision: 'accepted', actorType: 'inbound', actorEmail: input.fromAddress, dmarcResult: input.dmarc,
    subscriberId: input.subscriberId, inboundMessageId: input.inboundMessageId, at: input.at, detail: { from: 'signup_form', added: back.length } });
}
