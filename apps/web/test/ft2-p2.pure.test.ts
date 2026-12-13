/**
 * apps/web/test/ft2-p2.pure.test.ts — the pure rules behind the FT-2 Phase 2 screens.
 */
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  audienceComplete, describeRemoved, hasFileBlock, isResumablePause, removeFileBlocks, stripSubjectLabel, waitText,
} from '../src/lib/ft2.ts';
import { buildComposerFileBlock } from '../src/pages/Composer.tsx';
import * as he from '../src/i18n/he.ts';

const block = buildComposerFileBlock({
  id: 'b6f1c9a0-1e3e-4a3b-9c2d-8f7a6b5c4d3e', name: 'קטלוג תשפ"ז.pdf', sizeBytes: 2_411_724,
  requestAddress: 'cust-shop+file-a7f3k9x8m2q1w0e9r8t7y6u5v4@swenlly.com',
});

describe('removeFileBlocks: a template is text only, and nothing is dropped silently', () => {
  it('removes the composer block, names the file, and leaves the surrounding text', () => {
    const out = removeFileBlocks(`שלום רב\n\n${block}\n\nבברכה`);
    assert.equal(hasFileBlock(out.text), false);
    assert.equal(out.clean, true);
    assert.deepEqual(out.removed, [{ kind: 'block', name: 'קטלוג תשפ"ז.pdf' }]);
    assert.ok(out.text.includes('שלום רב') && out.text.includes('בברכה'));
    assert.ok(!out.text.includes('cust-shop+file-'), 'the request address inside the block goes with it');
    assert.ok(!/\n{3,}/.test(out.text), 'no gap is left where the block was');
  });

  it('removes two blocks and a stray pointer, and reports each one', () => {
    const out = removeFileBlocks(`${block}\n\nאמצע {{swenlly:file:x:lane:public-link}} סוף\n\n${block}`);
    assert.equal(out.clean, true);
    assert.equal(out.removed.filter((r) => r.kind === 'block').length, 2);
    assert.equal(out.removed.filter((r) => r.kind === 'pointer').length, 1);
    assert.ok(out.text.includes('אמצע') && out.text.includes('סוף'));
  });

  it('an unterminated token is still removed, so the API never sees one', () => {
    const out = removeFileBlocks('שורה\n{{ swenlly : file:abc');
    assert.equal(out.clean, true);
    assert.equal(hasFileBlock(out.text), false);
  });

  it('text with no block comes back unchanged and reports nothing', () => {
    const out = removeFileBlocks('סתם טקסט\nשורה שנייה');
    assert.equal(out.text, 'סתם טקסט\nשורה שנייה');
    assert.deepEqual(out.removed, []);
  });

  it('describeRemoved names every file, with the file name inside the sentence', () => {
    const text = describeRemoved([{ kind: 'block', name: 'a.pdf' }, { kind: 'block', name: null }, { kind: 'pointer' }]);
    assert.ok(text.includes('a.pdf'));
    assert.ok(text.includes(he.tmpl.removedUnnamed));
    assert.ok(text.includes(he.tmpl.removedPointer));
  });
});

describe('small rules', () => {
  it('waitText speaks minutes under an hour and hours above, in Hebrew number agreement', () => {
    assert.equal(waitText(1), 'דקה');
    assert.equal(waitText(2), 'שתי דקות');
    assert.equal(waitText(14), '14 דקות');
    assert.equal(waitText(61), 'שעתיים');
    assert.equal(waitText(0), 'דקה');
  });

  it('an audience is complete only with a kind, and a group needs its id', () => {
    assert.equal(audienceComplete({ kind: null, groupId: null }), false);
    assert.equal(audienceComplete({ kind: 'group', groupId: null }), false);
    assert.equal(audienceComplete({ kind: 'all', groupId: null }), true);
    assert.equal(audienceComplete({ kind: 'group', groupId: 'g1' }), true);
  });

  it('stripSubjectLabel removes only the locked prefix', () => {
    assert.equal(stripSubjectLabel('[פרסומת] מבצע'), 'מבצע');
    assert.equal(stripSubjectLabel('מבצע [פרסומת]'), 'מבצע [פרסומת]');
  });
});

describe('copy: each refusal has its own sentence', () => {
  it('every template refusal the API can return has copy', () => {
    for (const code of ['template_has_file_block', 'template_has_optout', 'template_has_label', 'template_has_sender_identity', 'template_name_taken']) {
      assert.ok(he.tmpl.refusal[code] && he.tmpl.refusal[code]!.length > 10, code);
    }
    const sentences = Object.values(he.tmpl.refusal);
    assert.equal(new Set(sentences).size, sentences.length, 'no two refusals share a sentence');
  });

  it('the three audience refusals differ, and each says nothing was sent', () => {
    const r = he.audience.refusal;
    assert.equal(new Set([r['audience_unchosen'], r['audience_group_unusable'], r['audience_empty']]).size, 3);
    for (const k of Object.keys(r)) assert.ok(r[k]!.includes('לא נשלח כלום'), k);
  });

  it('the test-send caps are never stated as 20 per day', () => {
    const all = JSON.stringify(he.testSend);
    assert.ok(!all.includes('20'));
  });
});

describe('isResumablePause: an allow-list of the four audience reasons (S-1)', () => {
  it('the four audience reasons resume', () => {
    for (const r of ['audience_changed', 'audience_empty', 'audience_group_unusable', 'audience_unchosen']) assert.equal(isResumablePause(r), true, r);
  });
  it('owner_inactive, operator, unknown strings and a missing reason never resume', () => {
    for (const r of ['owner_inactive', 'operator', 'something_new', '', null, undefined]) assert.equal(isResumablePause(r as never), false, String(r));
  });
});

describe('pausedBroadcast.sentLine (S-2)', () => {
  it('says nothing went out only when the count is 0', () => {
    assert.match(he.pausedBroadcast.sentLine(0), /לא נשלח כלום/);
    for (const n of [1, 2, 40]) assert.doesNotMatch(he.pausedBroadcast.sentLine(n), /לא נשלח כלום/);
    assert.match(he.pausedBroadcast.sentLine(40), /40 אנשים כבר קיבלו/);
  });
  it('no per-reason sentence claims that nothing was sent', () => {
    for (const t of Object.values(he.pausedBroadcast.reasons)) assert.doesNotMatch(t, /לא נשלח כלום/);
  });
});
