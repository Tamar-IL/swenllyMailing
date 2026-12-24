/**
 * apps/api/src/domain/broadcast/sendable.ts — who may be written to, said once.
 *
 * Active, with a live consent the person gave themselves, and not suppressed. Mailings, automations, the trial, the counts
 * before a send and the plan's reservation all read it from here. The database says it once more, in the guard on
 * `broadcast_recipients` (0426), because that is what makes it true whatever this code does; `test/integration/sendable.test.ts`
 * holds the two together over people in every state.
 *
 * `s` is the subscriber, `at` a SQL parameter holding the injected clock's now.
 */

import { leftOutSql, pausedSql } from '../preferences/held.ts';

/**
 * An address nothing may be sent to. A row that is not permanent and has no end (somebody who left) holds until it is taken
 * away, which joining again does.
 */
export const suppressedSql = (tenant: string, email: string, at: string): string =>
  `EXISTS (SELECT 1 FROM suppressions sup WHERE sup.tenant_id = ${tenant} AND sup.email = ${email} AND (sup.permanent OR sup.expires_at IS NULL OR sup.expires_at > ${at}))`;

/** The owner's own test address is never one of the people; a self-test (`test` true) is only those. */
export const sendableSql = (at: string, test = 'false'): string => `s.status = 'ACTIVE' AND s.is_test = ${test}
  AND EXISTS (SELECT 1 FROM consent_records c WHERE c.tenant_id = s.tenant_id AND c.subscriber_id = s.id
                 AND c.state = 'confirmed' AND c.revoked_at IS NULL AND c.trust_basis = 'dmarc_verified')
  AND NOT ${suppressedSql('s.tenant_id', 's.email', at)}`;

/**
 * An automation writes to them now: they may be written to, and did not ask for a break or leave out the topic it starts from
 * (`preferences/held.ts`). They wait in front of the step; the lateness limit then drops what is long past. The sweep and the
 * trial both ask here.
 */
export const automationWritesSql = (at: string, automation: string): string => `${sendableSql(at)} AND NOT ${pausedSql(at)}
  AND NOT EXISTS (SELECT 1 FROM automations au WHERE au.tenant_id = s.tenant_id AND au.id = ${automation} AND au.trigger_group_id IS NOT NULL AND ${leftOutSql('au.trigger_group_id')})`;
