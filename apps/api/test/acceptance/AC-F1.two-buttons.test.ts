/**
 * AC-F1 — "Uploading a file returns BOTH a Button-A public link (resolves to that file) and a
 * Button-B `mailto:` whose address carries the file's OPAQUE TOKEN."
 *
 * Plus the phase's other exit criterion, which is not an AC but is the reason the whole
 * `DeliveryLane` layer exists (architecture §3.0, decision ADV3, `docs/lessons.md` Advisor
 * 2026-09-07): **flip the public-link kill switch off and assert the product still delivers** —
 * Button A degrades to the attachment lane where the file fits and to an honest "unavailable"
 * state where it does not, with no 500s and no dangling links.
 *
 * WHAT THIS CANNOT PROVE, and QA must not claim: that the link RESOLVES TO THE FILE on the
 * founder's paid WorkDrive plan, and that the `role_id` mapping in `research/05 §2` is right.
 * Both need live credentials (architecture §3.4, decision record "live-credential items"). What
 * is proved here is that a link is minted, stored, rendered, and never becomes the file's
 * identity.
 */
import { after, before, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { clusterIsUp } from '../helpers/db.ts';
import { createTenant, createTestApp, type TestApp, type TestTenant } from '../helpers/app.ts';
import { laneSettings, publicLinks, seedStorageAccounts, uploadTestFile } from '../helpers/files.ts';
import { buildFileBlock } from '../../src/domain/files/buttons.ts';
import { findLanePlaceholders, lanePlaceholder, resolveLanePlaceholders } from '../../src/domain/delivery/placeholder.ts';
import { assertAudited, auditActions } from '../helpers/assertAudit.ts';

const MB = 1_000_000;

describe('AC-F1: the two-button block', () => {
  let t: TestApp; let shop: TestTenant;

  before(async () => {
    assert.ok(clusterIsUp(), 'the PostgreSQL cluster must be running: bash scripts/db-up.sh');
    t = await createTestApp({ label: 'acf1' });
    await seedStorageAccounts(t.db);
    shop = await createTenant(t.db, 'shop');
  });
  after(async () => { await t?.drop(); });

  it('an upload produces a public link AND a token-carrying mailto', async () => {
    const up = await uploadTestFile(t, shop, { name: 'catalogue.pdf', sizeBytes: 2 * MB });

    assert.equal(up.steps.stored, 'ok');
    assert.equal(up.steps.publicLink, 'ok', up.publicLinkError ?? '');
    assert.equal(up.steps.requestAddress, 'ok');

    // Button A: a link row exists and the block prints its URL in full.
    const links = await publicLinks(t.db, shop.id, up.file.id);
    assert.equal(links.length, 1);
    assert.equal(links[0]!.state, 'active');
    assert.ok(up.block.filteredHref, 'Button A must have a href');
    assert.equal(up.block.filteredHref, links[0]!.url);
    assert.ok(up.block.text.includes(links[0]!.url!), 'the URL is printed in full as visible text (§3.1 rule 1)');

    // Button B: the address carries the file's OPAQUE TOKEN, and the token is 128 bits of base32.
    assert.match(up.requestToken, /^[a-z2-7]{26}$/);
    assert.equal(up.block.requestAddress, `cust-shop+file-${up.requestToken}@${t.config.platformMailDomain}`);
    assert.equal(up.block.mailtoHref, `mailto:${up.block.requestAddress}`);
    assert.ok(up.block.text.includes(up.block.requestAddress),
      'the address is printed as TEXT as well as being a mailto (§3.1 rule 3)');
  });

  it('renders the UX §3.1 wire text exactly', async () => {
    const up = await uploadTestFile(t, shop, { name: 'מערכת שעות תשפ"ז.pdf', sizeBytes: 2_400_000 });
    const url = up.block.filteredHref!;

    const expected = [
      '──────────────────────────────',
      'הקובץ: מערכת שעות תשפ"ז.pdf (2.4 MB)',
      '',
      '▪ למי שיש אינטרנט מסונן (נטפרי / רימון / נטספארק):',
      `  ${url}`,
      '',
      '▪ למי שיש מייל בלבד:',
      '  השיבו להודעה הזו — והקובץ יישלח אליכם למייל.',
      '  אפשר גם לשלוח מייל ריק לכתובת:',
      `  ${up.block.requestAddress}`,
      '──────────────────────────────',
    ].join('\n');

    assert.equal(up.block.text, expected);
  });

  it('never names the vendor — the label describes the PERSON (§3.1 rule 4, §3.3 [BE] note)', async () => {
    const up = await uploadTestFile(t, shop, { name: 'vendor.pdf', sizeBytes: MB });
    for (const forbidden of ['Zoho', 'zoho', 'WorkDrive', 'Drive', 'public link', 'קישור ציבורי']) {
      assert.ok(!up.block.text.includes(forbidden), `the block must not contain ${JSON.stringify(forbidden)}`);
    }
    assert.ok(up.block.text.includes('למי שיש אינטרנט מסונן'));
    assert.ok(up.block.text.includes('למי שיש מייל בלבד'));
  });

  it('both audiences are always present, filtered-internet first (§3.1 rule 5)', async () => {
    const up = await uploadTestFile(t, shop, { name: 'order.pdf', sizeBytes: MB });
    const filtered = up.block.text.indexOf('למי שיש אינטרנט מסונן');
    const emailOnly = up.block.text.indexOf('למי שיש מייל בלבד');
    assert.ok(filtered >= 0 && emailOnly >= 0);
    assert.ok(filtered < emailOnly, 'filtered-internet is the one-step path and comes first');
  });

  it('the HTML part adds only a rule and bold labels — no styling, no images', async () => {
    const up = await uploadTestFile(t, shop, { name: 'html.pdf', sizeBytes: MB });
    assert.ok(up.block.html.includes('<hr>'));
    assert.ok(up.block.html.includes('<strong>'));
    assert.ok(!/<img|style=|background|<button|cid:/i.test(up.block.html),
      'a real button is an image or a styled link, and both die in the filter');
    assert.ok(up.block.html.includes(up.block.filteredHref!),
      'the URL stays visible as text inside its anchor, so stripping the markup loses nothing');
  });

  it('ADV3: a broadcast body stores a lane PLACEHOLDER, never a provider URL', async () => {
    const up = await uploadTestFile(t, shop, { name: 'placeholder.pdf', sizeBytes: MB });
    const body = `שלום\n${lanePlaceholder(up.file.id, 'public-link')}\nתודה`;

    assert.ok(!body.includes('http'), 'the STORED body carries no URL at all');
    const found = findLanePlaceholders(body);
    assert.equal(found.length, 1);
    assert.equal(found[0]!.fileId, up.file.id);
    assert.equal(found[0]!.laneId, 'public-link');

    // Resolved at render time, from the registry — so swapping the lane rewrites zero rows.
    const rendered = resolveLanePlaceholders(body, () => up.block.filteredHref);
    assert.ok(rendered.includes(up.block.filteredHref!));

    // A resolver that cannot answer leaves the placeholder visible rather than silently
    // dropping it: a broadcast that looks fine and delivers nothing is the worse failure.
    assert.equal(resolveLanePlaceholders(body, () => null), body);
  });

  it('the audit trail records the upload and the lane preparation', async () => {
    const up = await uploadTestFile(t, shop, { name: 'audited.pdf', sizeBytes: MB });
    const uploaded = await assertAudited(t.db, 'file.uploaded', shop.id);
    assert.equal(uploaded.decision, 'accepted');
    const actions = await auditActions(t.db, shop.id);
    assert.ok(actions.includes('file.lane_prepared'));
    assert.ok(up.file.id);
  });
});

/**
 * ADV3, the test the architecture asks for by name: "Phase 5 ships a test that flips the
 * public-link kill switch off and asserts the whole product still delivers."
 */
describe('ADV3: the public-link kill switch', () => {
  let t: TestApp; let shop: TestTenant;

  before(async () => {
    assert.ok(clusterIsUp(), 'the PostgreSQL cluster must be running');
    // The GLOBAL switch, exactly as an operator would set it when a filter vendor de-whitelists
    // the host. No code changes, no migration, no data rewrite.
    t = await createTestApp({ label: 'acf1kill', env: { LANE_PUBLIC_LINK_ENABLED: 'false' } });
    await seedStorageAccounts(t.db);
    shop = await createTenant(t.db, 'killswitch');
  });
  after(async () => { await t?.drop(); });

  it('a small file degrades to the attachment lane, with no dangling link', async () => {
    const up = await uploadTestFile(t, shop, { name: 'small.pdf', sizeBytes: 2 * MB });

    assert.equal(up.steps.publicLink, 'skipped_disabled', 'no provider call is made at all');
    assert.deepEqual(await publicLinks(t.db, shop.id, up.file.id), [], 'and no link row is written');

    assert.equal(up.block.filteredLane, 'attachment');
    assert.equal(up.block.filteredHref, null);
    assert.ok(!/https?:\/\//.test(up.block.text), 'no dangling link anywhere in the block');
    assert.ok(up.block.text.includes('הקובץ מצורף להודעה הזו.'));

    // The email-only path does not depend on that lane and is untouched.
    assert.ok(up.block.text.includes(up.block.requestAddress));
    assert.ok(up.block.text.includes('השיבו להודעה הזו'));
  });

  it('a large file degrades to an HONEST unavailable state, not a 500 and not a lie', async () => {
    const up = await uploadTestFile(t, shop, { name: 'huge.pdf', sizeBytes: 80 * MB });

    assert.equal(up.steps.stored, 'ok', 'the file still saved');
    assert.equal(up.block.filteredLane, null);
    assert.equal(up.block.filteredHref, null);
    assert.ok(!/https?:\/\//.test(up.block.text));
    assert.ok(up.block.text.includes('אין כרגע קישור זמין לקובץ הזה.'));
    assert.ok(up.block.text.includes('אפשר לקבל אותו במייל בדרך שמתוארת למטה.'),
      'the block stays self-healing across audiences (§3.2)');
    // Button B is unaffected: the product still delivers.
    assert.ok(up.block.text.includes(up.block.requestAddress));
  });

  it('the PER-TENANT switch is independent of the global one, and either off means off', async () => {
    // Global is already false here; prove the tenant column is read too by flipping it on a
    // second app where the global switch is ON.
    const t2 = await createTestApp({ label: 'acf1kill2' });
    try {
      await seedStorageAccounts(t2.db);
      const only = await createTenant(t2.db, 'tenantoff');
      await t2.db.withSystem((tx) => tx.query(
        `UPDATE tenants SET lane_public_link_enabled = false WHERE id = $1`, [only.id]));

      const settings = await laneSettings(t2, only.id);
      assert.equal(t2.config.lanes.publicLink, true, 'the global switch is ON');
      assert.equal(settings.publicLinkEnabled, false, 'and the tenant switch is OFF');
      assert.equal(t2.app.lanes.get('public-link').isEnabled(settings), false, 'either one off means off');

      const up = await uploadTestFile(t2, only, { name: 'tenantoff.pdf', sizeBytes: 2 * MB });
      assert.equal(up.steps.publicLink, 'skipped_disabled');
      assert.equal(up.block.filteredLane, 'attachment');
    } finally {
      await t2.drop();
    }
  });

  it('all three lanes still exist in the registry — the switch disables, it does not remove', async () => {
    const settings = await laneSettings(t, shop.id);
    assert.deepEqual(t.app.lanes.all().map((l) => l.id).sort(),
      ['attachment', 'private-share', 'public-link']);
    assert.deepEqual(t.app.lanes.enabled(settings).map((l) => l.id).sort(),
      ['attachment', 'private-share']);
  });

  it('building a block for a file with no lane at all never throws', async () => {
    // Every lane off: the worst case an operator can create by config alone.
    const t3 = await createTestApp({
      label: 'acf1kill3',
      env: {
        LANE_PUBLIC_LINK_ENABLED: 'false', LANE_PRIVATE_SHARE_ENABLED: 'false',
        LANE_ATTACHMENT_ENABLED: 'false',
      },
    });
    try {
      await seedStorageAccounts(t3.db);
      const dark = await createTenant(t3.db, 'alllanesoff');
      const settings = await laneSettings(t3, dark.id);
      const up = await uploadTestFile(t3, dark, { name: 'dark.pdf', sizeBytes: MB });

      const block = await buildFileBlock(t3.app.lanes, {
        file: up.file, tenantSlug: dark.slug, platformMailDomain: t3.config.platformMailDomain,
        requestToken: up.requestToken, tenant: settings,
      });
      assert.equal(block.filteredLane, null);
      assert.ok(block.text.includes('אין כרגע קישור זמין'));
      assert.equal(t3.app.lanes.chooseFor(up.file, settings), null,
        'and the request path reports "nothing can carry this" rather than pretending');
    } finally {
      await t3.drop();
    }
  });
});
