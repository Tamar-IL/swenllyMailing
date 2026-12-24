/**
 * The platform's mail to the OWNER and team, in both languages. The Hebrew was recorded before any English existed
 * (`golden/owner-mail.he.json`) and must stay byte for byte. Reader mail is not here: it does not follow anyone's screen.
 */
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import {
  assertDashboardMailRules, DASHBOARD_TEMPLATE_IDS, renderDashboardMail, type DashboardTemplateId, type DashboardTemplateParams,
} from '../../src/domain/mail/dashboardMail.ts';
import { composeDigest, type DigestInput } from '../../src/domain/digest/compose.ts';
import { renderTemplate, assertTemplateRules } from '../../src/domain/mail/templates.ts';

const GOLDEN = join(import.meta.dirname, '../golden/owner-mail.he.json');
const at = new Date('2026-10-09T05:30:00Z');
const base: DashboardTemplateParams = { code: '123456', at, tenantName: 'Green Books' };

/** Every branch of every template: each reason, one and many, with and without the optional parts. */
const variants: Array<Partial<DashboardTemplateParams>> = [
  {},
  { tenantName: null },
  { broadcastSubject: 'October news', sentCount: 3, count: 2, peopleCount: 1, people: ['a@example.net'], automationName: 'Welcome', note: 'call them', webhookHost: 'hooks.example.com', formName: 'Join us', who: 'Dana', role: 'owner', until: at },
  { sentCount: 1200, count: 1, automation: true, broadcastSubject: 'Welcome', role: 'member', peopleCount: 4, people: ['a@example.net'], note: null },
  ...['audience_changed', 'audience_empty', 'audience_group_unusable', 'audience_unchosen', 'plan_limit', 'owner_inactive', 'picture_missing', 'operator', 'unrecorded',
    'timeout', 'connection_failed', 'dns_failed', 'tls_failed', 'redirect', 'http_error', 'address_not_allowed', 'secret_unreadable',
    'near_limit', 'few_answers', 'declines', 'bounces', 'complaints', 'joined', 'removed', 'now_owner', 'now_editor', 'you_removed', 'you_now_owner', 'you_now_editor',
    'partly', 'stuck', 'refused', 'stopped_bounces', 'stopped_complaints', 'something_new']
    .flatMap((reason) => [{ reason, count: 1, sentCount: 0, who: 'Dana', role: 'member' as const, broadcastSubject: 'October news' }, { reason, count: 5, sentCount: 7 }]),
];

const digestBase: DigestInput = {
  windowEndDate: '10/09/2026', windowEndTime: '08:00', activeTotal: 41, pendingTotal: 0, newlyActive: 0, newlyUnsubscribed: 0, newlyBounced: 0,
  broadcasts: [], filesRequested: 0, filesPendingConfirmation: 0, quarantined: 0, rateLimited: 0, releasedByOperator: 0,
  driveDegraded: 0, driveRecipientsRefused: 0, driveAccountRefusals: 0, homeUrl: 'app.swenlly.test/home',
};
const busy = (n: number): DigestInput => ({
  ...digestBase, pendingTotal: n, newlyActive: n, newlyUnsubscribed: n, newlyBounced: n,
  broadcasts: Array.from({ length: n }, () => ({ subject: 'October news', delivered: 9, total: 10, bounced: n - 1, complained: n - 1 })),
  filesRequested: n + 1, filesPendingConfirmation: n - 1, quarantined: n, rateLimited: n, releasedByOperator: n, driveDegraded: n,
  driveRecipientsRefused: n, driveAccountRefusals: 0, outboundPaused: n > 1,
});
const digests: DigestInput[] = [digestBase, { ...digestBase, pendingTotal: 1 }, busy(1), busy(2), { ...busy(2), driveAccountRefusals: 3 }];

const notices = (lang?: 'he' | 'en') => Object.fromEntries(DASHBOARD_TEMPLATE_IDS.map((id: DashboardTemplateId) =>
  [id, variants.map((v) => renderDashboardMail(id, { ...base, ...v }, lang))]));
/** Each different message once, so the record stays readable; the order is the variants' own. */
const distinct = (all: ReturnType<typeof notices>) => Object.fromEntries(Object.entries(all).map(([id, m]) => [id, [...new Set(m.map((x) => JSON.stringify(x)))].map((x) => JSON.parse(x) as unknown)]));
const digestMails = (lang?: 'he' | 'en') => digests.map((input) => renderTemplate('owner_digest', {
  ownerName: 'Green Books', ownerContact: 'owner@example.com', at, digest: composeDigest(input, lang), ...(lang ? { lang } : {}),
}));

const HEBREW = /[\u0590-\u05FF]/;

describe('owner mail by language', () => {
  it('keeps every Hebrew message as it was, byte for byte, with no language saved and with Hebrew saved', () => {
    const now = { notices: distinct(notices()), digests: digestMails() };
    if (!existsSync(GOLDEN) && process.env['RECORD_GOLDEN'] === '1') writeFileSync(GOLDEN, `${JSON.stringify(now, null, 1)}\n`);
    const golden = JSON.parse(readFileSync(GOLDEN, 'utf8'));
    assert.deepEqual(now, golden);
    assert.deepEqual({ notices: distinct(notices('he')), digests: digestMails('he') }, golden);
  });

  it('writes every notice in English, under the same mail rules', () => {
    for (const [id, mails] of Object.entries(notices('en'))) {
      mails.forEach((m, i) => {
        assert.doesNotMatch(`${m.subject}\n${m.textBody}`, HEBREW, `${id} #${i}`);
        assert.deepEqual(assertDashboardMailRules(m), [], `${id} #${i}`);
        assert.doesNotMatch(m.textBody, /undefined|NaN|\[object/, `${id} #${i}`);
      });
    }
  });

  it('says in an invitation where to sign in, as an address to type and never a link', () => {
    for (const lang of ['he', 'en'] as const) {
      const m = renderDashboardMail('team_invite_code', { ...base, site: 'app.swenlly.test' }, lang);
      assert.match(m.textBody, /^app\.swenlly\.test$/m); assert.deepEqual(assertDashboardMailRules(m), []);
    }
  });

  it('writes the digest in English, identity block and rules included', () => {
    for (const m of digestMails('en')) {
      assert.doesNotMatch(`${m.subject}\n${m.textBody}`, HEBREW);
      assert.deepEqual(assertTemplateRules(m), []);
    }
  });

  it('carries what the Hebrew carries: the code, the names and the numbers', () => {
    const he = notices(), en = notices('en');
    for (const id of DASHBOARD_TEMPLATE_IDS) {
      he[id]!.forEach((m, i) => {
        const facts = `${m.subject}\n${m.textBody}`.match(/123456|Green Books|October news|Dana|hooks\.example\.com|Join us|a@example\.net|1,200/g) ?? [];
        for (const f of facts) assert.ok(`${en[id]![i]!.subject}\n${en[id]![i]!.textBody}`.includes(f), `${id} #${i}: ${f}`);
      });
    }
  });
});
