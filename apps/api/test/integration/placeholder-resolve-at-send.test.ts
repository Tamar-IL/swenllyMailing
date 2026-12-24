/**
 * apps/api/test/integration/placeholder-resolve-at-send.test.ts — the fix for the placeholder
 * hole named in the integration step: `send_broadcast`'s `buildBroadcastMessage` never called
 * `resolveLanePlaceholders`, so a stored `{{swenlly:file:...}}` token reached a recipient as
 * literal text instead of the two-button block it stands for.
 *
 * This drives the REAL path end to end — `composeBroadcast` through the real send gate,
 * `t.app.worker.drain()` running the real `send_broadcast` job handler — and reads what the fake
 * ESP actually captured, exactly as `docs/design/13-orchestrator-decisions.md` C2/Round-5 asks
 * every phase to prove its own send path with.
 */
import { after, before, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { clusterIsUp } from '../helpers/db.ts';
import { createTenant, createTestApp, type TestApp, type TestTenant } from '../helpers/app.ts';
import { seedStorageAccounts, uploadTestFile } from '../helpers/files.ts';
import { composeBroadcast, configureSender, subscribeAndConfirm } from '../helpers/broadcast.ts';
import { lanePlaceholder } from '../../src/domain/delivery/placeholder.ts';

const MB = 1_000_000;
const INTRO = 'שלום,\n\nהשבוע יצא הקטלוג החדש. אפשר לקבל אותו בשתי דרכים:';

describe('the placeholder hole: send_broadcast resolves {{swenlly:file:...}} before it ever leaves', () => {
  let t: TestApp;

  before(async () => {
    assert.ok(clusterIsUp(), 'the PostgreSQL cluster must be running: bash scripts/db-up.sh');
    t = await createTestApp({ label: 'phresolve' });
    await seedStorageAccounts(t.db);
  });
  after(async () => { await t?.drop(); });

  it('a real two-button block, stored as a placeholder, resolves to BOTH real buttons at send time', async () => {
    const shop = await createTenant(t.db, 'shop');
    await configureSender(t.db, shop.id);
    await subscribeAndConfirm(t, shop, 'reader@shop.example', 'reader1');

    const up = await uploadTestFile(t, shop, { name: 'קטלוג תשפ"ז.pdf', sizeBytes: 2.4 * MB });
    assert.ok(up.block.filteredHref, 'this test needs the public-link lane to have answered');

    // Stored exactly the way the composer would store it (`lint-file-block.test.ts`'s own
    // `storedBody`): the URL substring swapped for the placeholder, everything else — Button B's
    // mailto and address — left as the literal text `buildFileBlock` always writes.
    const storedBody = `${INTRO}\n\n${up.block.text.replace(up.block.filteredHref!, lanePlaceholder(up.file.id, 'public-link'))}`;
    assert.ok(!/https?:/i.test(storedBody), 'the STORED form carries no URL — ADV3');
    assert.ok(storedBody.includes('{{swenlly'), 'and it does carry the placeholder token');

    const { broadcast } = await composeBroadcast(t, shop.id, {
      subject: 'הקטלוג החדש', bodyText: storedBody, immediate: true,
    });
    await t.app.worker.drain();

    // `subscribeAndConfirm` itself already sent this address a confirmation and a welcome, so
    // filter to the BROADCAST message specifically — the same pattern `AC-B1` uses — rather than
    // asserting on the raw count of everything ever sent to the address.
    const mail = t.outbound.to('reader@shop.example').filter((m) => m.tag === `broadcast:shop:${broadcast.id}`);
    assert.equal(mail.length, 1, `expected exactly one broadcast send for ${broadcast.id}`);
    const body = mail[0]!.textBody;

    assert.ok(!body.includes('{{swenlly'), 'no literal placeholder residue ever reaches a recipient');
    assert.ok(body.includes(up.block.filteredHref!), 'Button A: the real, current public-link URL');
    assert.ok(body.includes(up.block.requestAddress), 'Button B: the request address, printed as text');
  });

  it('with the public-link lane switched off, the recipient gets only Button B — no URL, no residue', async () => {
    const shop = await createTenant(t.db, 'killswitch');
    await configureSender(t.db, shop.id);
    await subscribeAndConfirm(t, shop, 'reader@killswitch.example', 'reader2');

    // The block is built while the lane is still ON, exactly as a real owner would compose it —
    // the kill switch is what changes BETWEEN compose and the moment this batch actually sends,
    // which is precisely the case a compose-time-only resolution could never honour.
    const up = await uploadTestFile(t, shop, { name: 'מחירון.pdf', sizeBytes: MB });
    assert.ok(up.block.filteredHref, 'the lane must have answered while it was still enabled');
    const storedBody = `${INTRO}\n\n${up.block.text.replace(up.block.filteredHref!, lanePlaceholder(up.file.id, 'public-link'))}`;

    // Flip the switch an operator would flip — a config change, per tenant row, nothing rebuilt.
    // The attachment lane is disabled too, so `chooseForBroadcast` has NOTHING left to degrade to
    // and must produce the honest "no Button A" text rather than silently attaching the file.
    await t.db.withSystem((tx) => tx.query(
      `UPDATE tenants SET lane_public_link_enabled = false, lane_attachment_enabled = false
        WHERE id = $1`, [shop.id]));

    const { broadcast } = await composeBroadcast(t, shop.id, {
      subject: 'עדכון מחירים', bodyText: storedBody, immediate: true,
    });
    await t.app.worker.drain();

    const mail = t.outbound.to('reader@killswitch.example')
      .filter((m) => m.tag === `broadcast:killswitch:${broadcast.id}`);
    assert.equal(mail.length, 1);
    const body = mail[0]!.textBody;

    assert.ok(!body.includes('{{swenlly'), 'never literal placeholder text');
    assert.ok(!body.includes(up.block.filteredHref!), 'never the raw URL of a lane that is now off');
    assert.ok(!/https?:\/\//.test(body), 'no dangling link of any kind');
    assert.ok(body.includes('אין כרגע קישור זמין'), 'the UX-specified "no Button A" rendering');
    assert.ok(body.includes(up.block.requestAddress), 'Button B is completely untouched by the switch');
    assert.ok(body.includes('שלחו מייל ריק לכתובת הזו'), 'and still usable — the product still delivers');
    assert.deepEqual(mail[0]!.attachments ?? [], [], 'the attachment lane was disabled too — nothing was attached');
  });
});
