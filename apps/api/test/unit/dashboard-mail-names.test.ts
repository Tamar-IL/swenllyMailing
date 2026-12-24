/** Names that people type into our own mail: a mail program must find nothing in them to turn into a link. */
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { assertDashboardMailRules, renderDashboardMail, type DashboardTemplateId, type DashboardTemplateParams } from '../../src/domain/mail/dashboardMail.ts';

const at = new Date('2026-06-09T09:00:00Z');
const LINKED = /[\p{L}\p{N}-]+\.\p{L}{2,}/u;

describe('names in our own mail', () => {
  const mails: [DashboardTemplateId, Partial<DashboardTemplateParams>][] = [
    ['team_invite_code', { code: 'AAAA-BBBB-CCCC', role: 'member' }], ['team_changed_notice', { reason: 'joined', role: 'owner' }], ['team_changed_notice', { reason: 'you_removed' }],
    ['reply_to_verification_code', { code: '123456' }], ['broadcast_done_notice', { sentCount: 2 }], ['broadcast_failed_notice', { reason: 'partly', sentCount: 1, count: 1 }],
    ['broadcast_paused_notice', { reason: 'operator' }], ['broadcast_paused_notice', { reason: 'operator', automation: true }], ['automation_notice', { peopleCount: 0 }],
  ];
  it('a domain, with or without a scheme, a path or an address before it, is not one any more', () => {
    for (const bad of ['evil.com', 'זכיתם evil.com/win?x=1 כאן', 'www.evil.co.il', 'EVIL.example', 'http://evil.com/a', 'ftp://evil.com', 'me@evil.com', 'evil\u3002com', 'evil.\u200Bcom', 'קניות.קום', 'xn--4dbrk0ce.xn--p1ai']) {
      for (const [id, p] of mails) {
        const m = renderDashboardMail(id, { code: '', at, ...p, tenantName: bad, who: bad, broadcastSubject: bad, automationName: bad });
        const text = `${m.subject}\n${m.textBody}`.normalize('NFKC');
        assert.ok(!LINKED.test(text) && !text.includes('://') && !text.includes('win?'), `${id}, ${bad}: ${LINKED.exec(text)?.[0]}\n${text}`);
        assert.deepEqual(assertDashboardMailRules(m), []);
      }
    }
  });
  it('ordinary names stay as they are, and a business named after its site can still be recognised', () => {
    const name = (tenantName: string): string => renderDashboardMail('team_invite_code', { code: 'x', at, tenantName }).subject;
    for (const ok of ['חנות אור בע"מ', 'ש.ל. ספרים', 'J.P. Books', 'מהדורה 2.0', 'גן א\'']) assert.ok(name(ok).includes(ok), name(ok));
    assert.ok(name('books.co.il').includes('books co il'));
  });
});
