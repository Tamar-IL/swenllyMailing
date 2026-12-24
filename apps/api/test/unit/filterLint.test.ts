/**
 * The filter-safety lint (AC-B4, UX §2.4 pane C), rule by rule.
 *
 * The lint is pure, so this is where it gets exercised exhaustively; the acceptance test proves
 * that the SERVER refuses a send, which is the part a client-side lint cannot be trusted with.
 * Every one of the eleven rules gets a case that fires it and a case that does not, because a
 * rule that fires on everything is as useless as one that never fires.
 */
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  ADVERTISING_LABEL, LINT_RULE_IDS, containsOptOutInstruction, lintBroadcast,
  type LintInput, type LintRuleId,
} from '../../src/domain/broadcast/filterLint.ts';

const FOOTER = [
  '--', 'חנות אור · 03-1234567',
  'ההודעה נשלחה אליכם כי אישרתם הצטרפות לרשימת התפוצה ב-01/09/2026.',
  'להסרה מהרשימה, שלחו מייל ריק לכתובת:',
  `cust-shop+unsub-${'a'.repeat(26)}@mg.swenlly.test`,
  'ההסרה מיידית ואוטומטית. אין צורך לכתוב דבר בגוף ההודעה.',
].join('\n');

const CLEAN_BODY =
  'שלום,\n\nהשבוע פתחנו את החנות בשעות חדשות: ראשון עד חמישי, 9:00 עד 19:00.\nנשמח לראותכם.';

/** Button B as `buttons.ts` writes it: the §11 `+file-<token>@` slot, printed as plain text. */
const FILE_REQUEST_ADDRESS = `cust-shop+file-${'b'.repeat(26)}@mg.swenlly.test`;

/**
 * Real UUIDs, because `findLanePlaceholders` (the resolver's own parser, and now this lint's
 * too — see the note by the `import` above) only recognises one. `file-1` / `f1` / `f2` were the
 * LOOSE form the old, hand-rolled `PLACEHOLDER` regex accepted; a body containing one of those
 * is now what L-12 exists to catch, not a well-formed reference — so the tests that mean to
 * exercise a well-formed placeholder use these instead.
 */
const FILE_ID_1 = '9a3f4c2e-1b2c-4d3e-8f9a-0b1c2d3e4f5a';
const FILE_ID_2 = 'b2e1c3d4-5f6a-4b7c-8d9e-0f1a2b3c4d5e';

const base = (over: Partial<LintInput> = {}): LintInput => ({
  subject: `${ADVERTISING_LABEL} שעות פתיחה חדשות`,
  bodyText: CLEAN_BODY,
  bodyHtml: null,
  attachmentBytes: [],
  advertisingLabelRequired: true,
  senderIdentification: 'חנות אור · 03-1234567',
  footerText: FOOTER,
  linkAllowlist: ['swenlly.test'],
  attachmentMaxBytes: 15_000_000,
  ...over,
});

const rules = (input: LintInput): LintRuleId[] => lintBroadcast(input).findings.map((f) => f.rule);

describe('AC-B4: the filter-safety lint', () => {
  it('a plain, labelled, footer-carrying broadcast has no findings at all', () => {
    const result = lintBroadcast(base());
    assert.deepEqual(result.findings, []);
    assert.equal(result.status, 'pass');
    assert.equal(result.sendable, true);
  });

  it('implements every rule the UX table names, L-01 to L-11, plus L-12 (the malformed-placeholder guard)', () => {
    assert.deepEqual([...LINT_RULE_IDS], [
      'L-01', 'L-02', 'L-03', 'L-04', 'L-05', 'L-06', 'L-07', 'L-08', 'L-09', 'L-10', 'L-11', 'L-12', 'L-13', 'L-14', 'L-15', 'L-16', 'L-17', 'L-18',
    ]);
  });

  it('L-01 blocks an embedded image, in either part, however it is written', () => {
    for (const over of [
      { bodyHtml: `<p>${CLEAN_BODY}</p><img src="https://cdn.example.com/flyer.jpg">` },
      { bodyText: `${CLEAN_BODY}\n![מודעה](https://cdn.example.com/flyer.jpg)` },
      { bodyHtml: `<div style="background-image: url(https://cdn.example.com/x.png)">${CLEAN_BODY}</div>` },
      { bodyHtml: `<p>${CLEAN_BODY}</p><img src="cid:flyer001">` },
    ]) {
      const result = lintBroadcast(base(over));
      assert.ok(result.findings.some((f) => f.rule === 'L-01'), `L-01 should fire for ${JSON.stringify(over)}`);
      assert.equal(result.sendable, false, 'an image is a BLOCKING finding');
    }
  });

  it('L-02 blocks a message that is an image with nothing to read once it is stripped', () => {
    const result = lintBroadcast(base({
      bodyText: 'מצורף',
      bodyHtml: '<img src="https://cdn.example.com/whole-flyer.jpg">',
    }));
    assert.ok(rules(base({ bodyText: 'מצורף', bodyHtml: '<img src="https://x.example/a.jpg">' })).includes('L-02'));
    assert.equal(result.sendable, false);
  });

  it('L-02 does NOT fire on a short text-only note — brevity is not the failure it catches', () => {
    assert.ok(!rules(base({ bodyText: 'החנות סגורה מחר.' })).includes('L-02'));
  });

  it('L-03 warns about a link to a domain that is not on the allowlist, and names it', () => {
    const result = lintBroadcast(base({ bodyText: `${CLEAN_BODY}\nhttps://example.co.il/sale` }));
    const finding = result.findings.find((f) => f.rule === 'L-03');
    assert.ok(finding);
    assert.equal(finding.severity, 'warn', 'a raw external link is a warning, not a block');
    assert.match(finding.message, /example\.co\.il/);
    assert.equal(result.sendable, true, 'the owner may send after acknowledging it');
    assert.equal(result.status, 'warn');
  });

  it('L-03 stays quiet for an allowlisted domain', () => {
    assert.ok(!rules(base({ bodyText: `${CLEAN_BODY}\nhttps://app.swenlly.test/x` })).includes('L-03'));
  });

  it('L-04 BLOCKS a link hidden behind "לחצו כאן", in HTML or in markdown', () => {
    for (const over of [
      { bodyHtml: `<p>${CLEAN_BODY} <a href="https://example.co.il/sale">לחצו כאן</a></p>` },
      { bodyText: `${CLEAN_BODY}\n[לחצו כאן](https://example.co.il/sale)` },
    ]) {
      const result = lintBroadcast(base(over));
      assert.ok(result.findings.some((f) => f.rule === 'L-04'), `L-04 should fire for ${JSON.stringify(over)}`);
      assert.equal(result.sendable, false);
    }
  });

  it('L-04 accepts the shape it asks for: the full address printed as visible text', () => {
    const result = lintBroadcast(base({
      bodyHtml: `<p>${CLEAN_BODY} <a href="https://example.co.il/sale">https://example.co.il/sale</a></p>`,
    }));
    assert.ok(!result.findings.some((f) => f.rule === 'L-04'));
    assert.ok(result.findings.some((f) => f.rule === 'L-03'), 'still a warning about the destination');
  });

  it('L-05 blocks a public-link lane with no second path for the email-only half of the audience', () => {
    const orphan = `${CLEAN_BODY}\n{{swenlly:file:${FILE_ID_1}:lane:public-link}}`;
    assert.ok(rules(base({ bodyText: orphan })).includes('L-05'));
    assert.equal(lintBroadcast(base({ bodyText: orphan })).sendable, false);

    // The second path as the two-button generator ACTUALLY writes it: a real `+file-<token>@`
    // request address (§3.1 rule 3), not a `:lane:mailto` placeholder. `mailto` was never a lane
    // in the grammar, so the version of this assertion written in Phase 4 was checking a shape no
    // body could ever contain — see `integration/lint-file-block.test.ts` for the re-check.
    const paired = `${CLEAN_BODY}\n{{swenlly:file:${FILE_ID_1}:lane:public-link}}\n${FILE_REQUEST_ADDRESS}`;
    assert.ok(!rules(base({ bodyText: paired })).includes('L-05'), 'the two-button block satisfies it');

    // The lane placeholders that carry the file to the recipient without a browser also satisfy it.
    for (const lane of ['private-share', 'attachment']) {
      const viaLane = `${CLEAN_BODY}\n{{swenlly:file:${FILE_ID_1}:lane:public-link}}\n{{swenlly:file:${FILE_ID_1}:lane:${lane}}}`;
      assert.ok(!rules(base({ bodyText: viaLane })).includes('L-05'), `a ${lane} lane is a second path`);
    }
  });

  it('L-05 blocks a hand-pasted share link too — the case it is named for carries no placeholder', () => {
    for (const url of [
      'https://workdrive.zohoexternal.com/external/9f2c1a77bd',
      'https://drive.google.com/file/d/1AbCdEfGhIjK/view',
    ]) {
      const pasted = `${CLEAN_BODY}\nהקובץ כאן: ${url}`;
      assert.ok(rules(base({ bodyText: pasted })).includes('L-05'), url);
      assert.equal(lintBroadcast(base({ bodyText: pasted })).sendable, false);
      assert.ok(!rules(base({ bodyText: `${pasted}\n${FILE_REQUEST_ADDRESS}` })).includes('L-05'),
        'giving the email-only half an address is the fix the rule asks for');
    }
  });

  it('L-05 leaves an ordinary web link alone — that is L-03\'s warning, not a block', () => {
    const body = `${CLEAN_BODY}\nהפרטים באתר: https://shop.example.co.il/hours`;
    assert.ok(!rules(base({ bodyText: body })).includes('L-05'));
    assert.ok(rules(base({ bodyText: body })).includes('L-03'));
  });

  it('L-06 warns about two files in one broadcast — "reply to this message" can only mean one', () => {
    const two = `${CLEAN_BODY}\n${FILE_REQUEST_ADDRESS}\n{{swenlly:file:${FILE_ID_1}:lane:public-link}}` +
      `\n{{swenlly:file:${FILE_ID_2}:lane:public-link}}`;
    const result = lintBroadcast(base({ bodyText: two }));
    assert.ok(result.findings.some((f) => f.rule === 'L-06' && f.severity === 'warn'));
    assert.equal(result.sendable, true);
  });

  it('L-07 blocks an attachment over the CONFIGURED limit and reports the real size (A6)', () => {
    const result = lintBroadcast(base({ attachmentBytes: [24_000_000], attachmentMaxBytes: 15_000_000 }));
    const finding = result.findings.find((f) => f.rule === 'L-07');
    assert.ok(finding);
    assert.match(finding.message, /24MB/, 'the message quotes the real size, not the doc\'s "20MB"');
    assert.equal(result.sendable, false);
    assert.ok(!rules(base({ attachmentBytes: [1_000_000] })).includes('L-07'));
  });

  it('L-08 warns on an empty subject and on one over 70 characters', () => {
    assert.ok(rules(base({ subject: `${ADVERTISING_LABEL} ` })).includes('L-08'));
    assert.ok(rules(base({ subject: `${ADVERTISING_LABEL} ${'א'.repeat(80)}` })).includes('L-08'));
    assert.ok(!rules(base()).includes('L-08'));
  });

  it('L-09 BLOCKS a subject whose "פרסומת" chip was removed by a paste (AC-B6)', () => {
    const result = lintBroadcast(base({ subject: 'שעות פתיחה חדשות' }));
    assert.ok(result.findings.some((f) => f.rule === 'L-09'));
    assert.equal(result.sendable, false);
  });

  it('L-09 stays quiet for a tenant that is not required to label', () => {
    assert.ok(!rules(base({ subject: 'שעות פתיחה חדשות', advertisingLabelRequired: false })).includes('L-09'));
  });

  it('L-10 BLOCKS a missing identification line or a footer with no removal instruction', () => {
    assert.ok(rules(base({ senderIdentification: '   ' })).includes('L-10'));
    assert.ok(rules(base({ footerText: '--\nחנות אור' })).includes('L-10'));
    assert.equal(lintBroadcast(base({ footerText: '--\nחנות אור' })).sendable, false);
  });

  it('L-11 blocks a tracking pixel, including the hidden and zero-size shapes', () => {
    for (const html of [
      '<img src="https://track.example.com/o.gif" width="1" height="1">',
      '<img src="https://track.example.com/o.gif" style="display:none">',
      '<img src="https://track.example.com/o.gif" width="0" height="0">',
    ]) {
      assert.ok(rules(base({ bodyHtml: `<p>${CLEAN_BODY}</p>${html}` })).includes('L-11'), html);
    }
  });

  it('L-12 blocks a MALFORMED placeholder — the resolver would leave it as literal text', () => {
    const validId = '9a3f4c2e-1b2c-4d3e-8f9a-0b1c2d3e4f5a';
    for (const malformed of [
      // wrong lane name — the old, loose lint would have accepted this
      `{{swenlly:file:${validId}:lane:mailto}}`,
      // not a UUID — the old lint's `[A-Za-z0-9_-]+` accepted any id at all
      '{{swenlly:file:not-a-uuid:lane:public-link}}',
      // truncated / hand-edited
      `{{swenlly:file:${validId}:lane:}}`,
    ]) {
      const result = lintBroadcast(base({ bodyText: `${CLEAN_BODY}\n${malformed}` }));
      assert.ok(result.findings.some((f) => f.rule === 'L-12'), `L-12 should fire for ${malformed}`);
      assert.equal(result.sendable, false, `${malformed} must not be sendable`);
    }
  });

  it('L-12 stays quiet for a real, well-formed placeholder', () => {
    const validId = '9a3f4c2e-1b2c-4d3e-8f9a-0b1c2d3e4f5a';
    const body = `${CLEAN_BODY}\n{{swenlly:file:${validId}:lane:public-link}}`;
    assert.ok(!rules(base({ bodyText: body })).includes('L-12'));
  });

  it('containsOptOutInstruction demands BOTH the wording and a real per-recipient address', () => {
    assert.equal(containsOptOutInstruction(FOOTER), true);
    assert.equal(containsOptOutInstruction('להסרה מהרשימה, שלחו מייל'), false, 'no address');
    assert.equal(containsOptOutInstruction(`cust-shop+unsub-${'a'.repeat(26)}@x`), false, 'no instruction');
  });

  it('a broadcast can carry several findings at once and the worst severity decides', () => {
    const result = lintBroadcast(base({
      subject: 'ללא סימון',
      bodyText: `${CLEAN_BODY}\nhttps://example.co.il/sale`,
    }));
    assert.deepEqual(result.blocking.map((f) => f.rule), ['L-09']);
    assert.deepEqual(result.warnings.map((f) => f.rule), ['L-03']);
    assert.equal(result.sendable, false, 'one blocking finding is enough');
  });
});
