/**
 * AC-D1 — "The dashboard shows, per customer: subscriber count by consent status, broadcasts
 * sent, delivery/bounce signals, the file-share audit trail, and inbound anomaly flags — legible
 * enough that a non-technical owner can confirm 'the automation happened.'"
 *
 * The criterion has two halves and this file tests both, because testing only the first would be
 * the exact failure PRD §10 risk 3 names:
 *
 *  1. **The data is served, tenant-scoped.** Each of the five things the criterion enumerates is
 *     asserted through the real HTTP route with a real session.
 *  2. **It is legible.** "Legible" is not a mood here — UX §5.3 turns it into nine named
 *     mechanisms, and the ones that live in the API are testable facts:
 *       L1  every feed row is a TYPED event, never prose, and never an unmapped raw action
 *       L2  the self-test narrates a real message, line by line, with real timestamps
 *       L3  the message we sent in the owner's name is retrievable, verbatim
 *       L4  `ממתינים לאישור` is its own counter, and the pending row carries its TTL deadline
 *       L7  the heartbeat reports when we last processed something
 *       L8  "nothing happened" is a fact the API states, not a blank response
 *
 * The fixture is not hand-inserted rows: a subscriber is created by POSTing a REAL signed
 * inbound message through the webhook and letting the actual pipeline run. So what the dashboard
 * shows is what the automation actually did, which is the only version of this test worth having.
 */
import { after, before, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { clusterIsUp, token } from '../helpers/db.ts';
import { createTenant, createTestApp, type TestApp, type TestTenant } from '../helpers/app.ts';
import { deliverInbound } from '../helpers/inbound.ts';
import { api, signIn, type Session } from '../helpers/dashboard.ts';
import { FEED_ACTIONS } from '../../src/domain/dashboard/feed.ts';
import { scenarios } from '../../src/adapters/fakes/scenarios.ts';

const READER = 'reader@example.com';
const REQUEST_TEXT = 'שלום, אשמח להצטרף לרשימת התפוצה. תודה!';

describe('AC-D1: the dashboard shows what the automation did', () => {
  let t: TestApp; let shop: TestTenant; let session: Session;
  const ownerEmail = 'owner@shop.example';

  before(async () => {
    assert.ok(clusterIsUp(), 'the PostgreSQL cluster must be running: bash scripts/db-up.sh');
    t = await createTestApp({ label: 'acd1' });
    shop = await createTenant(t.db, 'shop', { ownerEmail });
    session = await signIn(t, shop, { email: ownerEmail });

    // ---- a real subscriber, produced by the real pipeline ------------------------------------
    await deliverInbound(t, {
      to: shop.address('+subscribe'), from: READER, body: REQUEST_TEXT, messageId: '<d1-1>',
    });
    const confirmToken = await t.db.withTenant(shop.id, async (tx) => (await tx.query<{
      confirm_token: string;
    }>(`SELECT confirm_token FROM subscribers WHERE email = $1::citext`, [READER])).rows[0]!.confirm_token);
    await deliverInbound(t, {
      to: shop.address(`+confirm-${confirmToken}`), from: READER, body: 'כן', messageId: '<d1-2>',
    });

    // ---- a pending one, so the AC-S4 tile and its TTL have something to show ------------------
    await deliverInbound(t, {
      to: shop.address('+subscribe'), from: 'waiting@example.com', body: 'הצטרפות', messageId: '<d1-3>',
    });

    // ---- a spoofed one: AC-I2's quarantine, which AC-D1 must surface as an anomaly ------------
    await deliverInbound(t, {
      to: shop.address('+subscribe'), from: 'spoofed@example.com', body: 'הצטרפות',
      messageId: '<d1-4>', scenario: scenarios.dmarcFail(),
    });

    // ---- the owner's own self-test message (D12/B5: is_test, excluded from the counts) --------
    await deliverInbound(t, {
      to: shop.address('+subscribe'), from: ownerEmail, body: 'בדיקה', messageId: '<d1-5>',
    });

    // ---- a broadcast that went out, with a delivery and a bounce (AC-B5's signals) ------------
    // Phase 4 owns the send path; these rows stand in for its output so the READ path AC-D1
    // covers can be proved now rather than after that build lands.
    await t.db.withTenant(shop.id, async (tx) => {
      const subscriberId = (await tx.query<{ id: string }>(
        `SELECT id FROM subscribers WHERE email = $1::citext`, [READER])).rows[0]!.id;
      const bc = (await tx.query<{ id: string }>(
        `INSERT INTO broadcasts (tenant_id, subject, body_text, lint_status,
            has_advertising_label, has_sender_identification, has_optout_instructions)
         VALUES ($1,'עדכון חודש אלול','גוף ההודעה','pass',true,true,true) RETURNING id`,
        [shop.id])).rows[0]!.id;
      const rec = (await tx.query<{ id: string }>(
        `INSERT INTO broadcast_recipients (tenant_id, broadcast_id, subscriber_id, email)
         VALUES ($1,$2,$3,'placeholder@invalid') RETURNING id`,
        [shop.id, bc, subscriberId])).rows[0]!.id;
      await tx.query(
        `UPDATE broadcast_recipients SET status='delivered', sent_at=now(), delivered_at=now()
          WHERE id=$1`, [rec]);
      await tx.query(
        `UPDATE broadcasts SET status='sent', materialized_at=now(), started_at=now(),
            completed_at=now(), recipient_count=1 WHERE id=$1`, [bc]);
      await tx.query(
        `INSERT INTO delivery_events (tenant_id, provider_event_id, event_type, email,
            broadcast_id, broadcast_recipient_id, occurred_at)
         VALUES ($1,'evt-d1','delivered',$2::citext,$3,$4, now())`,
        [shop.id, READER, bc, rec]);
      await tx.query(
        `INSERT INTO suppressions (tenant_id, email, reason) VALUES ($1,'gone@example.com','hard_bounce')`,
        [shop.id]);

      // ---- a file with a granted share and a denial: AC-F7's ledger ---------------------------
      const storageAccountId = await t.db.withSystem(async (sys) => (await sys.query<{ id: string }>(
        `INSERT INTO storage_accounts (provider, kind, display_name, credential_ref, root_folder_id)
         VALUES ('gdrive','private_share','central','GOOGLE_OAUTH_REFRESH_TOKEN','root')
         ON CONFLICT (provider, credential_ref) DO UPDATE SET display_name = excluded.display_name
         RETURNING id`)).rows[0]!.id);
      const fileId = (await tx.query<{ id: string }>(
        `INSERT INTO files (tenant_id, name, size_bytes, sha256, blob_key)
         VALUES ($1,'מערכת שעות תשפ"ז.pdf',2400000,repeat('c',64),'blob/shop/1') RETURNING id`,
        [shop.id])).rows[0]!.id;
      const tokenId = (await tx.query<{ id: string }>(
        `INSERT INTO file_request_tokens (tenant_id, file_id, token) VALUES ($1,$2,$3) RETURNING id`,
        [shop.id, fileId, token('shop-file')])).rows[0]!.id;
      await tx.query(
        `INSERT INTO public_links (tenant_id, file_id, storage_account_id, external_id, link_id, url)
         VALUES ($1,$2,$3,'ext-1','lnk-1','https://example.invalid/file')`,
        [shop.id, fileId, storageAccountId]);
      const copyId = (await tx.query<{ id: string }>(
        `INSERT INTO file_copies (tenant_id, file_id, storage_account_id, external_id, state, activated_at)
         VALUES ($1,$2,$3,'drive-1','active', now()) RETURNING id`,
        [shop.id, fileId, storageAccountId])).rows[0]!.id;
      const granted = (await tx.query<{ id: string }>(
        `INSERT INTO file_requests (tenant_id, file_id, token_id, requester_email, dmarc_result,
            trust_basis, state, lane_id, resolved_at)
         VALUES ($1,$2,$3,$4::citext,'pass','subscriber','granted','private_share', now())
         RETURNING id`, [shop.id, fileId, tokenId, READER])).rows[0]!.id;
      await tx.query(
        `INSERT INTO file_shares (tenant_id, file_id, copy_id, file_request_id, recipient_email,
            provider_permission_id) VALUES ($1,$2,$3,$4,$5::citext,'perm-1')`,
        [shop.id, fileId, copyId, granted, READER]);
      await tx.query(
        `INSERT INTO file_requests (tenant_id, file_id, token_id, requester_email, dmarc_result,
            trust_basis, state) VALUES ($1,$2,$3,'stranger@example.com','pass','unknown',
            'pending_confirmation')`, [shop.id, fileId, tokenId]);
    });
  });
  after(async () => { await t?.drop(); });

  // -------------------------------------------------------------------------------------------
  // 1. "subscriber count by consent status"  (+ L4)
  // -------------------------------------------------------------------------------------------
  it('serves the subscriber counts by consent status, with the self-test row excluded', async () => {
    const home = await api<{
      counters: { active: number; pending: number; unsubscribed: number; bounced: number; total: number };
      consentMode: string;
    }>(t, session, 'GET', '/api/home');
    assert.equal(home.status, 200);
    assert.equal(home.body.counters.active, 1, 'the confirmed reader');
    assert.equal(home.body.counters.pending, 1, 'the one who has not replied כן');
    // D12/B5: the owner's own test message made a subscriber, and it must not be in these numbers
    // — a counter the owner reads as "my list" that includes their own test is a lie by one.
    assert.equal(home.body.counters.total, 2, 'the is_test row must not be counted');
    // AC-S6, shown in the dashboard, in the place the owner looks.
    assert.equal(home.body.consentMode, 'double_opt_in');
  });

  it('L4: the pending row carries its TTL deadline, so AC-S5 is a visible promise', async () => {
    const page = await api<{ rows: { email: string; status: string; pendingExpiresAt: string | null }[] }>(
      t, session, 'GET', '/api/subscribers?status=PENDING');
    assert.equal(page.status, 200);
    const pending = page.body.rows.find((r) => r.email === 'waiting@example.com');
    assert.ok(pending, 'the pending subscriber must appear under its own tab');
    assert.ok(pending.pendingExpiresAt, 'without the deadline the countdown cannot be rendered');
    assert.ok(new Date(pending.pendingExpiresAt) > new Date(),
      'the deadline must be in the future for a live PENDING row');
  });

  it('the status tabs are a filter, and each tab returns only its own status', async () => {
    for (const status of ['ACTIVE', 'PENDING', 'UNSUBSCRIBED', 'BOUNCED']) {
      const page = await api<{ rows: { status: string }[]; total: number }>(
        t, session, 'GET', `/api/subscribers?status=${status}`);
      assert.equal(page.status, 200);
      assert.ok(page.body.rows.every((r) => r.status === status), `${status} tab leaked another status`);
      assert.equal(page.body.total, page.body.rows.length);
    }
    const bad = await api(t, session, 'GET', '/api/subscribers?status=NONSENSE');
    assert.equal(bad.status, 400, 'an unknown status is a bad request, not a silent empty list');
  });

  it('search finds a subscriber by a pasted address — the F1 path from a "הסר" reply', async () => {
    const page = await api<{ rows: { email: string }[] }>(
      t, session, 'GET', `/api/subscribers?q=${encodeURIComponent(READER)}`);
    assert.deepEqual(page.body.rows.map((r) => r.email), [READER]);
    const none = await api<{ rows: unknown[] }>(t, session, 'GET', '/api/subscribers?q=nobody@nowhere');
    assert.deepEqual(none.body.rows, [], 'an empty search result is an empty list, not an error');
  });

  // -------------------------------------------------------------------------------------------
  // 2. "broadcasts sent" + 3. "delivery/bounce signals"
  // -------------------------------------------------------------------------------------------
  it('serves the broadcasts sent and their delivery outcomes', async () => {
    const list = await api<{ rows: { id: string; subject: string; status: string;
      outcomes: { delivered: number; bounced: number }; paced: { sent: number; total: number } }[] }>(
      t, session, 'GET', '/api/broadcasts');
    assert.equal(list.status, 200);
    const broadcast = list.body.rows[0];
    assert.ok(broadcast, 'the sent broadcast must be listed');
    assert.equal(broadcast.subject, 'עדכון חודש אלול');
    assert.equal(broadcast.status, 'sent');
    assert.equal(broadcast.outcomes.delivered, 1);

    const report = await api<{
      outcomes: { delivered: number; bounced: number; complained: number };
      failures: unknown[]; unsubscribes: unknown[]; bodyText: string;
    }>(t, session, 'GET', `/api/broadcasts/${broadcast.id}`);
    assert.equal(report.status, 200);
    assert.equal(report.body.outcomes.delivered, 1);
    assert.equal(report.body.outcomes.bounced, 0);
    assert.deepEqual(report.body.failures, [], 'nothing failed, so the "who did not get it" list is empty');
    // §2.5: the owner must be able to see exactly what recipients received.
    assert.equal(report.body.bodyText, 'גוף ההודעה');
  });

  it('AC-B5: a hard-bounce suppression surfaces as an action-strip card, not silently', async () => {
    const home = await api<{ actionStrip: { kind: string; count: number }[] }>(
      t, session, 'GET', '/api/home');
    const bounces = home.body.actionStrip.find((c) => c.kind === 'bounces');
    assert.ok(bounces, 'a suppressed address with no card is a list that shrinks with no explanation');
    assert.equal(bounces.count, 1);
  });

  // -------------------------------------------------------------------------------------------
  // 4. "the file-share audit trail"  (AC-F7)
  // -------------------------------------------------------------------------------------------
  it('serves "who has received this file" as a ledger of decisions, not of attempts', async () => {
    const files = await api<{ files: { id: string; name: string; recipientCount: number }[] }>(
      t, session, 'GET', '/api/files');
    const file = files.body.files[0];
    assert.ok(file);
    assert.equal(file.name, 'מערכת שעות תשפ"ז.pdf');
    assert.equal(file.recipientCount, 1);

    const ledger = await api<{
      summary: { recipients: number; denied: number; pending: number };
      rows: { requesterEmail: string; dmarc: string; decision: string; revocable: boolean }[];
    }>(t, session, 'GET', `/api/files/${file.id}/recipients`);
    assert.equal(ledger.status, 200);
    assert.equal(ledger.body.summary.recipients, 1);
    assert.equal(ledger.body.summary.pending, 1, 'the unknown requester is still awaiting a decision');

    const granted = ledger.body.rows.find((r) => r.requesterEmail === READER);
    assert.ok(granted, 'the granted share must be in the ledger');
    // AC-F7 names the fields: sender, DMARC result, allowlist/confirm status, file, tenant, time.
    assert.equal(granted.dmarc, 'pass');
    assert.equal(granted.decision, 'shared_drive');
    // UX §8 concern 7: revocation is offered on a Drive share and never on an attachment.
    assert.equal(granted.revocable, true);

    const pending = ledger.body.rows.find((r) => r.requesterEmail === 'stranger@example.com');
    assert.equal(pending?.decision, 'confirm_sent');
    assert.equal(pending?.revocable, false);
  });

  it('the file detail names the two receiving paths by AUDIENCE, never by vendor (ADV3)', async () => {
    const files = await api<{ files: { id: string }[] }>(t, session, 'GET', '/api/files');
    const detail = await api<{ file: {
      readiness: string;
      paths: {
        publicLink: { url: string; audience: string } | null;
        requestAddress: { address: string; audience: string } | null;
      };
    } }>(t, session, 'GET', `/api/files/${files.body.files[0]!.id}`);
    assert.equal(detail.status, 200);
    assert.equal(detail.body.file.readiness, 'ready', 'both paths exist, so the block is complete');
    assert.equal(detail.body.file.paths.publicLink?.audience, 'filtered_internet');
    assert.equal(detail.body.file.paths.requestAddress?.audience, 'email_only');
    assert.match(detail.body.file.paths.requestAddress!.address, /^cust-shop\+file-[a-z2-7]{26}@/);
    // The response must not leak the vendor: the lane is swappable by construction.
    assert.doesNotMatch(JSON.stringify(detail.body).toLowerCase(), /zoho|workdrive|drive\.google/);
  });

  // -------------------------------------------------------------------------------------------
  // 5. "inbound anomaly flags"  (AC-I2 / AC-I4 made visible)
  // -------------------------------------------------------------------------------------------
  it('serves the inbound log, the quarantine, and the approval queue', async () => {
    const inbound = await api<{
      all: { fromAddress: string | null; status: string }[];
      quarantine: { fromAddress: string | null; reason: string; dmarc: string }[];
      approvals: { requesterEmail: string; dmarc: string }[];
      footnote: { droppedAtEntry: number; windowDays: number };
    }>(t, session, 'GET', '/api/inbound');
    assert.equal(inbound.status, 200);
    assert.ok(inbound.body.all.length >= 5, 'every message that resolved to this tenant is logged');

    const spoofed = inbound.body.quarantine.find((q) => q.fromAddress === 'spoofed@example.com');
    assert.ok(spoofed, 'AC-I2 requires the blocked message to produce a dashboard entry');
    assert.equal(spoofed.dmarc, 'fail');

    // §2.8's security-load-bearing rule, as a data fact: a quarantined row carries no approval
    // affordance, and the only rows in the approval queue are DMARC-verified file requests.
    assert.ok(inbound.body.approvals.every((a) => a.dmarc === 'pass'),
      'the approval queue must never contain a message that failed sender verification');
    assert.deepEqual(inbound.body.approvals.map((a) => a.requesterEmail), ['stranger@example.com']);
    assert.equal(typeof inbound.body.footnote.droppedAtEntry, 'number');
  });

  it('the quarantine surfaces as an action-strip card', async () => {
    const home = await api<{ actionStrip: { kind: string; count: number }[] }>(
      t, session, 'GET', '/api/home');
    assert.ok(home.body.actionStrip.some((c) => c.kind === 'quarantine'));
    assert.ok(home.body.actionStrip.some((c) => c.kind === 'approvals'));
  });

  // -------------------------------------------------------------------------------------------
  // The legibility half — L1, L3, L7, L8
  // -------------------------------------------------------------------------------------------
  it('L1: the feed returns TYPED events, never prose, and never an unmapped action', async () => {
    const feed = await api<{ events: {
      type: string; category: string; actorEmail: string | null; at: string;
      sentMessages: { auditId: string; template: string }[];
    }[] }>(t, session, 'GET', '/api/activity');
    assert.equal(feed.status, 200);
    assert.ok(feed.body.events.length > 0);

    // The whole contract of UX §2.1D: the server sends a type, the client renders the sentence.
    const allowed = new Set(['subscribe', 'broadcast', 'file', 'blocked']);
    for (const e of feed.body.events) {
      assert.ok(allowed.has(e.category), `unknown feed category ${e.category}`);
      assert.ok(e.type.includes('.'), `feed type ${e.type} is not a typed event`);
      assert.ok(!Number.isNaN(Date.parse(e.at)));
    }
    // No Hebrew anywhere in the payload: a sentence from the server would mean two sources of
    // truth for the same copy.
    assert.doesNotMatch(JSON.stringify(feed.body), /[֐-׿]/,
      'the feed must not contain rendered Hebrew — the client owns the sentences');

    const types = feed.body.events.map((e) => e.type);
    assert.ok(types.includes('subscribe.requested'));
    assert.ok(types.includes('subscribe.confirmed'));
    assert.ok(types.includes('inbound.quarantined'));
  });

  it('the feed filter chips narrow to their own category', async () => {
    for (const category of ['subscribe', 'blocked']) {
      const feed = await api<{ events: { category: string }[] }>(
        t, session, 'GET', `/api/activity?category=${category}`);
      assert.equal(feed.status, 200);
      assert.ok(feed.body.events.length > 0, `the ${category} chip must have rows`);
      assert.ok(feed.body.events.every((e) => e.category === category));
    }
  });

  it('L3: the message we sent in the owner\'s name is retrievable, verbatim', async () => {
    const feed = await api<{ events: {
      type: string; sentMessages: { auditId: string; template: string }[];
    }[] }>(t, session, 'GET', '/api/activity');
    const requested = feed.body.events.find((e) => e.type === 'subscribe.requested');
    assert.ok(requested, 'the subscribe request must be in the feed');
    assert.ok(requested.sentMessages.length > 0,
      'the confirmation we sent must be offered as a disclosure on the event that caused it');

    const echo = await api<{
      available: boolean; subject: string; textBody: string; to: string; replyTo: string;
    }>(t, session, 'GET', `/api/activity/messages/${requested.sentMessages[0]!.auditId}`);
    assert.equal(echo.status, 200);
    assert.equal(echo.body.available, true);
    // The exact copy of UX §4.1 — the owner sees what the recipient saw, not a summary of it.
    assert.match(echo.body.subject, /^אישור הצטרפות לרשימת התפוצה של/);
    assert.match(echo.body.textBody, /כדי לאשר, השיבו להודעה הזו במילה:/);
    // A9: nothing we send contains a link, and the echo proves it to the owner.
    assert.doesNotMatch(echo.body.textBody, /https?:\/\//);
    // QA-02: the field the report caught typed-but-never-checked. decision A2 requires the
    // confirmation's real Reply-To to be the machine `+confirm-<token>@` address, never `bare` —
    // a bare reply cannot activate anyone, so the echo must show the address that actually can.
    assert.match(echo.body.replyTo, /^cust-shop\+confirm-[a-z2-7]{26}@mg\.swenlly\.test$/,
      `QA-02: the L3 echo must show the REAL Reply-To, got "${echo.body.replyTo}"`);
  });

  it('L3 (QA-02): the welcome mail\'s echo shows the OWNER\'s real email, not the machine confirm address', async () => {
    const feed = await api<{ events: {
      type: string; sentMessages: { auditId: string; template: string }[];
    }[] }>(t, session, 'GET', '/api/activity');
    const confirmed = feed.body.events.find((e) => e.type === 'subscribe.confirmed');
    assert.ok(confirmed, 'the confirmation event must be in the feed');
    const welcomeRef = confirmed.sentMessages.find((m) => m.template === 'welcome');
    assert.ok(welcomeRef, 'the welcome mail must be offered as an L3 disclosure on subscribe.confirmed');

    const echo = await api<{ available: boolean; replyTo: string }>(
      t, session, 'GET', `/api/activity/messages/${welcomeRef!.auditId}`);
    assert.equal(echo.body.available, true);
    // Decision A2: the welcome's Reply-To is the OWNER's own mailbox (a reply here is a real
    // conversation, not a command) — the opposite slot from the confirmation above, and exactly
    // the case QA-02 showed the old hardcoded `bare` got wrong for every non-bare template.
    assert.equal(echo.body.replyTo, ownerEmail);
  });

  it('L7: the heartbeat reports when we last processed something', async () => {
    const beat = await api<{ lastInboundAt: string | null; checkedAt: string; state: string }>(
      t, session, 'GET', '/api/heartbeat');
    assert.equal(beat.status, 200);
    assert.ok(beat.body.lastInboundAt, 'five messages arrived; the heartbeat cannot be empty');
    assert.equal(beat.body.state, 'listening');
    assert.ok(!Number.isNaN(Date.parse(beat.body.checkedAt)));
  });

  it('L8: "nothing happened" is a fact the API states', async () => {
    const home = await api<{ lastActivityAt: string | null }>(t, session, 'GET', '/api/home');
    assert.ok(home.body.lastActivityAt,
      'the quiet card needs a real "last thing that happened", not the absence of a field');
    assert.ok(FEED_ACTIONS.length > 10, 'the quiet calculation must cover the whole feed vocabulary');

    // A brand-new tenant is the other half: quiet, but not broken.
    const quietTenant = await createTenant(t.db, 'quiet');
    const quietSession = await signIn(t, quietTenant, { email: 'owner@quiet.example' });
    const quiet = await api<{
      lastActivityAt: string | null; heartbeat: { state: string };
      checklist: { selfTestPassed: boolean; complete: boolean };
      counters: { total: number };
    }>(t, quietSession, 'GET', '/api/home');
    assert.equal(quiet.status, 200);
    assert.equal(quiet.body.lastActivityAt, null);
    assert.equal(quiet.body.counters.total, 0);
    // "unknown", not "stale": on day zero nothing is wrong, and telling a new customer their
    // system looks stale would be the first thing they ever read from us, and false.
    assert.equal(quiet.body.heartbeat.state, 'unknown');
    assert.equal(quiet.body.checklist.selfTestPassed, false);
    assert.equal(quiet.body.checklist.complete, false);
  });

  it('L2: the self-test narrates the owner\'s own message, step by step', async () => {
    // The checklist already knows the pipeline ran for the owner's address (§2.1A step 2).
    const home = await api<{ checklist: { selfTestPassed: boolean; selfTestAt: string | null } }>(
      t, session, 'GET', '/api/home');
    assert.equal(home.body.checklist.selfTestPassed, true);
    assert.ok(home.body.checklist.selfTestAt);

    const idle = await api<{ status: string; lines: unknown[]; subscribeAddress: string }>(
      t, session, 'GET', '/api/self-test');
    assert.equal(idle.status, 200);
    assert.equal(idle.body.status, 'idle', 'nothing armed yet');
    assert.match(idle.body.subscribeAddress, /^cust-shop\+subscribe@/);

    // Arming sends nothing — the owner mails their own address; we only start watching.
    const outboundBefore = t.outbound.sent.length;
    const armed = await api<{ status: string }>(t, session, 'POST', '/api/self-test');
    assert.equal(armed.status, 200);
    assert.equal(t.outbound.sent.length, outboundBefore,
      'arming the self-test must not send mail: the owner sends it, from their own phone');
    // The owner's earlier message is inside the grace window, so the narration picks it up.
    assert.notEqual(armed.body.status, 'idle');

    const running = await api<{
      status: string;
      lines: { step: string; at: string; address: string | null }[];
    }>(t, session, 'GET', '/api/self-test');
    const steps = running.body.lines.map((l) => l.step);
    assert.ok(steps.includes('received'), 'step 1: we got the message');
    assert.ok(steps.includes('verified'), 'step 2: the entire user-facing surface of DMARC');
    assert.ok(steps.includes('classified'), 'step 3: we recognised what they wanted');
    // Every line is timestamped from a real row — visual §4.13 forbids a synthesised rhythm.
    for (const line of running.body.lines) assert.ok(!Number.isNaN(Date.parse(line.at)));
    const received = running.body.lines.find((l) => l.step === 'received');
    assert.equal(received?.address, ownerEmail);
  });

  it('settings show the consent mode as read-only, with the reason (AC-S6 + D8)', async () => {
    const settings = await api<{
      tenant: { consentMode: string }; consentModeEditable: boolean;
      unsubscribeCore: string;
      settings: { digestEnabled: boolean; digestHourLocal: number };
      addresses: { kind: string; address: string }[];
    }>(t, session, 'GET', '/api/settings');
    assert.equal(settings.status, 200);
    assert.equal(settings.body.tenant.consentMode, 'double_opt_in');
    // D8: recorded and displayed (AC-S6), but not a self-serve switch to the weaker mode.
    assert.equal(settings.body.consentModeEditable, false);
    // D9: built (backend, 2026-09-10) — a real toggle, on by default (the F5 hedge).
    assert.equal(settings.body.settings.digestEnabled, true);
    assert.equal(settings.body.settings.digestHourLocal, 8);
    assert.match(settings.body.unsubscribeCore, /\{unsubscribeAddress\}/);
    assert.deepEqual(settings.body.addresses.map((a) => a.kind).sort(), ['bare', 'subscribe']);
  });
});
