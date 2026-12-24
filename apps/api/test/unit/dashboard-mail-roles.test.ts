/** Every role and every change of one, in both languages: a mail that breaks our own rules for mail is never sent, and nobody would hear of it. */
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { assertDashboardMailRules, renderDashboardMail } from '../../src/domain/mail/dashboardMail.ts';
import { ROLES } from '../../src/domain/team/roles.ts';

const base = { code: 'AAAA-BBBB-CCCC', at: new Date('2026-06-09T09:00:00Z'), tenantName: 'חנות אור', who: 'דני' };
const EVENTS = ['joined', 'removed', 'now_owner', 'now_editor', 'now_viewer', 'now_bookkeeper', 'areas_changed'];

describe('our mail about roles', () => {
  for (const lang of ['he', 'en'] as const) {
    it(`${lang}: each one may be sent, and says something of its own`, () => {
      const bodies = [
        ...ROLES.map((role) => renderDashboardMail('team_invite_code', { ...base, role }, lang)),
        ...EVENTS.flatMap((e) => (e === 'joined' ? [e] : [e, `you_${e}`])).map((reason) => renderDashboardMail('team_changed_notice', { ...base, reason }, lang)),
      ].map((m) => { assert.deepEqual(assertDashboardMailRules(m), []); assert.ok(!/undefined/.test(m.textBody), m.textBody); return m.textBody; });
      assert.equal(new Set(bodies).size, bodies.length);
    });
  }
});
