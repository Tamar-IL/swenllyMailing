/**
 * apps/api/test/integration/template-send-limits.test.ts — decision C5.
 *
 * **THE BUG THIS FILE EXISTS FOR.** Phase 5 found it in the file templates and fixed it there;
 * Round 4 item C5 recorded that the Phase-2 templates carry the identical latent risk. Both
 * `tenants.display_name` and `tenants.owner_email` are FREE TEXT typed on the settings screen and
 * are bounded nowhere. Every template interpolates them into lines that already carry fixed copy,
 * and `sendMailHandler` ENFORCES the §4.0 rule-2 ceiling of 72 characters — so a long business
 * name does not produce an ugly mail, it produces a job that **throws at send time, retries,
 * exhausts its attempts and dies with the recipient never hearing anything at all.**
 *
 * `unit/templates.test.ts` asserts `assertTemplateRules` directly, which proves the rendering.
 * That is not enough: the criterion is "does the message actually LEAVE". So this file drives the
 * REAL `sendMailHandler` through the REAL queue and worker (no re-implementation of the check),
 * and asserts on two things the unit test cannot see — the job reaching `done`, and the fake ESP
 * holding a message for every template.
 */
import { after, before, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { clusterIsUp } from '../helpers/db.ts';
import { createTenant, createTestApp, type TestApp, type TestTenant } from '../helpers/app.ts';
import { enqueueMail, type SendMailPayload } from '../../src/domain/mail/send.ts';
import { TEMPLATE_IDS, rejectionCopy } from '../../src/domain/mail/templates.ts';

/** Exactly 60 characters, as decision C5 words it. A real Haredi institution name is this long. */
const LONG_OWNER = 'מוסדות תלמוד תורה וישיבת בני הישיבות דחסידי סאדיגורה ירושלים';

/** The owner's own contact address, equally unbounded, and a single unbreakable token. */
const LONG_CONTACT = 'mazkirut.hanhala.mosdot@ttorah-benei-hayeshivot-sadigura.example.co.il';

/** The owner-editable welcome paragraph (UX §4.2). Capped at ~400 chars — not at 72. */
const LONG_WELCOME_TEXT =
  'תודה רבה שהצטרפתם לרשימת התפוצה שלנו. נשמח לעדכן אתכם בכל החדשות, בשעות הפתיחה '
  + 'המעודכנות ובכל מבצע שיוצא לדרך, ותמיד אפשר להשיב להודעה הזו ולשאול כל שאלה.';

const AT = new Date('2026-09-08T12:34:00.000Z').toISOString();

// FT-2: `import_invite` is deliberately NOT freely sendable — the send path re-checks a live import
// batch, the person's PENDING state, suppression and the platform block list before it sends (see
// `jobs/handlers/sendMail.ts`). Its text rules are asserted in `test/unit/importInvite.test.ts` and
// its send gate in the B1 import tests.
const SENDABLE_IDS = TEMPLATE_IDS.filter((id) => id !== 'import_invite');

describe('C5: every template still sends when the owner name is 60 characters', () => {
  let t: TestApp;
  let shop: TestTenant;

  before(async () => {
    assert.ok(clusterIsUp(), 'the PostgreSQL cluster must be running: bash scripts/db-up.sh');
    t = await createTestApp({ label: 'c5tpl' });
    shop = await createTenant(t.db, 'mosdot', {
      displayName: LONG_OWNER,
      ownerEmail: LONG_CONTACT,
    });
    assert.equal(LONG_OWNER.length, 60, 'the case C5 names is a 60-character business name');
  });
  after(async () => { await t?.drop(); });

  /** One payload per template, with every optional parameter that template interpolates. */
  const payloadFor = (templateId: SendMailPayload['templateId'], to: string): SendMailPayload => {
    const copy = rejectionCopy('lane_unavailable', LONG_OWNER, LONG_CONTACT);
    return {
      templateId, to, tenantId: shop.id, replyTo: { kind: 'bare' }, at: AT,
      params: {
        ownerWelcomeText: LONG_WELCOME_TEXT,
        pendingTtlDays: 7,
        fileName: 'מערכת שעות לשנת הלימודים תשפ"ז — מחזור א׳ ומחזור ב׳ מעודכנת.pdf',
        fileSize: '2.4 MB',
        recipientEmail: 'a-rather-long-address@some-long-domain.example.co.il',
        reason: copy.reason,
        remedy: copy.remedy,
      },
    };
  };

  it('every template reaches the recipient — the job completes, it does not die in the queue', async () => {
    const recipients = new Map(SENDABLE_IDS.map((id) => [id, `${id}@recipient.example`]));

    for (const id of SENDABLE_IDS) {
      await t.db.withSystem((tx) => enqueueMail(tx, t.app.queue, payloadFor(id, recipients.get(id)!)));
    }
    await t.app.worker.drain();

    // The failure mode is silent, so assert on the queue itself first: a violated §4.0 rule shows
    // up as a `dead` (or still-`queued`) job carrying the reason, and nothing else anywhere.
    const stuck = await t.db.withSystem(async (tx) => (await tx.query<{
      kind: string; state: string; last_error: string | null;
    }>(`SELECT kind, state::text AS state, last_error FROM jobs WHERE state <> 'done'`)).rows);
    assert.deepEqual(stuck, [], 'no send_mail job may be left unsent by the 72-character rule');

    for (const id of SENDABLE_IDS) {
      const sent = t.outbound.to(recipients.get(id)!);
      assert.equal(sent.length, 1, `${id} must actually have been handed to the ESP`);
      for (const line of sent[0]!.textBody.split('\n')) {
        assert.ok(line.length <= 72, `${id} sent a ${line.length}-character line: ${JSON.stringify(line)}`);
      }
      // The wrapping must not have eaten the owner's identity block (§4.0 rule 6) — the name is
      // wrapped across lines, so it is the words that must survive, not the single line.
      assert.ok(sent[0]!.textBody.includes('ההודעה נשלחה באמצעות Swenlly'), `${id} lost its signature`);
      assert.ok(sent[0]!.textBody.includes('מוסדות תלמוד תורה'), `${id} lost the owner's name`);
    }
  });

  it('the owner-editable welcome paragraph is wrapped too — it is the second unbounded field', async () => {
    await t.db.withSystem((tx) => enqueueMail(tx, t.app.queue, {
      ...payloadFor('welcome', 'welcome-longtext@recipient.example'),
      params: { ...payloadFor('welcome', 'x@y.example').params, ownerWelcomeText: 'א'.repeat(300) },
    }));
    await t.app.worker.drain();

    const sent = t.outbound.to('welcome-longtext@recipient.example');
    assert.equal(sent.length, 1, 'a 300-character welcome paragraph must not stop the mail');
    for (const line of sent[0]!.textBody.split('\n')) assert.ok(line.length <= 72);
  });
});
