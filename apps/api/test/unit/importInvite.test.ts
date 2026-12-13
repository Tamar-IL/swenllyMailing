import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { renderTemplate, assertTemplateRules } from '../../src/domain/mail/templates.ts';
import { lintBroadcast } from '../../src/domain/broadcast/filterLint.ts';

const render = (ttl = 7) => renderTemplate('import_invite', { ownerName: 'דוד כהן', ownerContact: 'david@example.co.il', at: new Date('2026-12-01T10:00:00Z'), pendingTtlDays: ttl });

describe('import_invite template (B1)', () => {
  it('passes the section 4.0 rules and carries no link or url', () => {
    const m = render();
    assert.deepEqual(assertTemplateRules(m), []);
    assert.doesNotMatch(m.subject + m.textBody, /https?:|www\.|\.com\b|<a|cid:/i);
  });
  it('asks for כן, offers לא ביקשתי, promises silence, names the owner and the expiry', () => {
    const m = render(9);
    assert.match(m.textBody, /\nכן\n/);
    assert.match(m.textBody, /\nלא ביקשתי\n/);
    assert.match(m.textBody, /לא תקבלו שום הודעה נוספת/);
    assert.match(m.textBody, /בתוך 9 ימים/);
    assert.match(m.subject, /דוד כהן/);
  });
  it('is not the subscribe_confirmation text', () => {
    assert.notEqual(render().textBody, renderTemplate('subscribe_confirmation', { ownerName: 'דוד כהן', ownerContact: 'david@example.co.il', at: new Date() }).textBody);
  });
  it('passes the broadcast filter lint; the only finding is L-10 (the broadcast opt-out footer), which an invite replaces with the reply לא ביקשתי', () => {
    const m = render();
    const r = lintBroadcast({
      subject: m.subject, bodyText: m.textBody, advertisingLabelRequired: false,
      senderIdentification: 'דוד כהן', footerText: m.textBody.slice(m.textBody.indexOf('\n--\n')),
      linkAllowlist: [], attachmentMaxBytes: 1_000_000,
    });
    assert.deepEqual(r.findings.map((f) => f.rule), ['L-10']);
    assert.equal(r.blocking.length, 1, 'L-10 is the sole blocker and is inapplicable to a transactional invite');
  });
});
