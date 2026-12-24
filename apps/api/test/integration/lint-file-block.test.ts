/**
 * apps/api/test/integration/lint-file-block.test.ts — L-05, re-checked against a REAL file block.
 *
 * Phase 4 wrote L-05 against the ADV3 lane-placeholder grammar, before Phase 5's two-button
 * generator existed. Re-checking it now that real blocks exist found it wrong in both directions,
 * so this file drives the lint with output from `buildFileBlock` itself rather than a hand-typed
 * imitation — the whole point of the re-check is that the imitation is what went stale.
 *
 * The two failures, and the two halves of this file:
 *
 *   FALSE POSITIVE. The block always offers Button B as a real `+file-<token>@` address, never as
 *   a `:lane:mailto` placeholder — and `mailto` was never a lane in the grammar, so the old
 *   `lanes.has('mailto')` could not be true for any body ever written. The lint blocked the
 *   product's own generated block: the one shape guaranteed to serve both audiences.
 *
 *   FALSE NEGATIVE. An owner pasting a raw Zoho or Drive link carries no placeholder at all, so
 *   the case L-05 is actually named for was never examined. UX §2.4 says חסימה; it was getting an
 *   acknowledgeable L-03 warning.
 *
 * `linkAllowlist` is left empty on purpose in both halves: L-05 is about the people who have no
 * browser at all, so whether a link would OPEN is L-03's question, not this one.
 */
import { after, before, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { clusterIsUp } from '../helpers/db.ts';
import { createTenant, createTestApp, type TestApp, type TestTenant } from '../helpers/app.ts';
import { seedStorageAccounts, uploadTestFile, type UploadedFile } from '../helpers/files.ts';
import { lanePlaceholder } from '../../src/domain/delivery/placeholder.ts';
import { ADVERTISING_LABEL, lintBroadcast, type LintInput } from '../../src/domain/broadcast/filterLint.ts';

const MB = 1_000_000;

const FOOTER = [
  '--', 'חנות אור · 03-1234567',
  'ההודעה נשלחה אליכם כי אישרתם הצטרפות לרשימת התפוצה ב-01/09/2026.',
  'להסרה מהרשימה, שלחו מייל ריק לכתובת:',
  `cust-shop+unsub-${'a'.repeat(26)}@mg.swenlly.test`,
  'ההסרה מיידית ואוטומטית. אין צורך לכתוב דבר בגוף ההודעה.',
].join('\n');

const INTRO = 'שלום,\n\nהשבוע יצא הקטלוג החדש. אפשר לקבל אותו בשתי דרכים:';

const base = (over: Partial<LintInput> = {}): LintInput => ({
  subject: `${ADVERTISING_LABEL} הקטלוג החדש`,
  bodyText: INTRO,
  bodyHtml: null,
  attachmentBytes: [],
  advertisingLabelRequired: true,
  senderIdentification: 'חנות אור · 03-1234567',
  footerText: FOOTER,
  linkAllowlist: [],
  attachmentMaxBytes: 15 * MB,
  ...over,
});

const ruleIds = (input: LintInput): string[] => lintBroadcast(input).findings.map((f) => f.rule);

describe('L-05 re-check: a real two-button block is filter-safe; a pasted share link is not', () => {
  let t: TestApp;
  let shop: TestTenant;
  let up: UploadedFile;
  /** The body as it is STORED (ADV3: no row ever holds a provider URL). */
  let storedBody: string;

  before(async () => {
    assert.ok(clusterIsUp(), 'the PostgreSQL cluster must be running: bash scripts/db-up.sh');
    t = await createTestApp({ label: 'l05' });
    await seedStorageAccounts(t.db);
    shop = await createTenant(t.db, 'shop');
    up = await uploadTestFile(t, shop, { name: 'קטלוג תשפ"ז.pdf', sizeBytes: 2.4 * MB });
    assert.ok(up.block.filteredHref, 'this test needs the public-link lane to have answered');

    storedBody = `${INTRO}\n\n${up.block.text.replace(up.block.filteredHref!, lanePlaceholder(up.file.id, 'public-link'))}`;
    assert.ok(!/https?:/i.test(storedBody), 'the stored form carries a placeholder, never a URL');
  });
  after(async () => { await t?.drop(); });

  it('the generated block, as STORED, has no findings at all — it is the shape the product wants', () => {
    const result = lintBroadcast(base({ bodyText: storedBody }));
    assert.deepEqual(result.findings, [],
      `a body the composer itself produced must lint clean; got ${JSON.stringify(result.findings.map((f) => f.rule))}`);
    assert.equal(result.sendable, true);
  });

  it('L-05 does not fire on Button A\'s placeholder — Button B\'s address IS the second path', () => {
    assert.ok(!ruleIds(base({ bodyText: storedBody })).includes('L-05'));
    // And it is the address that carries it: strip Button B and the same body is refused.
    const withoutButtonB = storedBody.split('\n')
      .filter((l) => !l.includes(up.block.requestAddress) && !l.includes('שלחו מייל ריק לכתובת הזו'))
      .join('\n');
    assert.ok(ruleIds(base({ bodyText: withoutButtonB })).includes('L-05'),
      'a public-link offer with the email path removed is exactly what L-05 exists to block');
  });

  it('the `mailto:` of Button B is never read as an external link (L-03) or a hidden one (L-04)', () => {
    // The stored HTML part, same rule as the text part: Button A is a placeholder, Button B is a
    // real `mailto:` anchor. So the ONLY link the lint sees here is the mailto.
    const storedHtml = up.block.html.replaceAll(up.block.filteredHref!, lanePlaceholder(up.file.id, 'public-link'));
    assert.ok(storedHtml.includes(`mailto:${up.block.requestAddress}`), 'Button B is still a mailto anchor');
    const found = ruleIds(base({ bodyText: storedBody, bodyHtml: storedHtml }));
    assert.ok(!found.includes('L-03'), 'a mailto: has no destination host to warn about');
    assert.ok(!found.includes('L-04'), 'the address is its own visible text (§3.1 rule 3)');
  });

  it('the RESOLVED block still sends: one acknowledgeable warning about the host, nothing blocking', () => {
    // An owner who pasted the rendered block rather than using the composer's button. The host
    // warning is correct and is a warning; what must not happen is a block.
    const resolved = lintBroadcast(base({ bodyText: `${INTRO}\n\n${up.block.text}`, bodyHtml: up.block.html }));
    assert.equal(resolved.sendable, true, 'the generated block is never unsendable');
    assert.deepEqual(resolved.findings.map((f) => f.rule), ['L-03'],
      'the only finding is L-03 on the link destination, which the owner may acknowledge');
  });

  it('L-05 DOES block a hand-pasted share link with no email-request line beside it', () => {
    for (const url of [
      up.block.filteredHref!,
      'https://drive.google.com/file/d/1AbCdEfGhIjK/view?usp=sharing',
      'https://www.dropbox.com/s/abc123/catalogue.pdf?dl=0',
      'https://workdrive.zohoexternal.com/external/9f2c1a77bd',
    ]) {
      const pasted = `${INTRO}\n\nהקטלוג נמצא כאן:\n${url}\n\nתודה.`;
      const result = lintBroadcast(base({ bodyText: pasted }));
      assert.ok(result.findings.some((f) => f.rule === 'L-05' && f.severity === 'block'),
        `L-05 must block a bare share link: ${url}`);
      assert.equal(result.sendable, false, `${url} must not be sendable`);
    }
  });

  it('...and stops blocking as soon as the email-only half is given a way to ask', () => {
    const url = 'https://drive.google.com/file/d/1AbCdEfGhIjK/view';
    const withAddress = `${INTRO}\n\n${url}\n\nאפשר גם לשלוח מייל ריק לכתובת:\n${up.block.requestAddress}`;
    assert.ok(!ruleIds(base({ bodyText: withAddress })).includes('L-05'));

    const withMailto = `${INTRO}\n\n${url}\n\n[כתבו לנו](mailto:${up.block.requestAddress})`;
    assert.ok(!ruleIds(base({ bodyText: withMailto })).includes('L-05'));
  });

  it('an ordinary link to the owner\'s own website is L-03\'s business, not L-05\'s', () => {
    const body = `${INTRO}\n\nהפרטים באתר שלנו:\nhttps://shop.example.co.il/catalogue\n\nתודה.`;
    const found = ruleIds(base({ bodyText: body }));
    assert.ok(found.includes('L-03'), 'a non-allowlisted destination is still worth a warning');
    assert.ok(!found.includes('L-05'),
      'a block that fires on ordinary links is a block owners learn to route around');
  });
});
