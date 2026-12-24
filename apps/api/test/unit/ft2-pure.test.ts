/**
 * apps/api/test/unit/ft2-pure.test.ts — the FT-2 Phase 2 pure rules: group names, template
 * surrounds, test-send caps (decision R3: 10/day, 5/hour), and the review digests.
 */
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { checkGroupName, isReservedGroupName } from '../../src/domain/groups/groupsPure.ts';
import { normaliseForLint, countFileBlocks, stripAdvertisingLabel, templateSurroundsConflict } from '../../src/domain/templates/templatesPure.ts';
import { TEST_SEND_PER_DAY, TEST_SEND_PER_HOUR, evaluateLimit, dayStart } from '../../src/domain/testsend/testsendPure.ts';
import {
  broadcastSendDigest, digestMatches, groupMembershipDigest, groupSaveDigest, templateSaveDigest,
} from '../../src/lib/reviewDigest.ts';

const RESERVED = ['כל', 'all', 'everyone'];

describe('group names', () => {
  it('accepts ordinary names, including ones that merely start with the reserved letters', () => {
    for (const n of ['כללי', 'כלים', 'לקוחות VIP']) assert.equal(checkGroupName(n, RESERVED).ok, true, n);
  });
  it('refuses a reserved first token, in either language', () => {
    for (const n of ['כל', 'כל הלקוחות', 'All customers', 'ALL']) {
      const v = checkGroupName(n, RESERVED);
      assert.deepEqual(v.ok ? null : v.code, 'reserved_group_name', n);
    }
  });
  it('refuses empty, over-long, and NUL names', () => {
    assert.equal((checkGroupName('   ', RESERVED) as { code: string }).code, 'name_required');
    assert.equal((checkGroupName('x'.repeat(41), RESERVED) as { code: string }).code, 'name_too_long');
    assert.equal(checkGroupName('x'.repeat(40), RESERVED).ok, true);
    assert.equal(checkGroupName('a\u0000b', RESERVED).ok, false);
    assert.equal(checkGroupName(42, RESERVED).ok, false);
  });
  it('folds case and marks for the reserved comparison', () => {
    assert.equal(isReservedGroupName('Éveryone', ['everyone']), true);
  });
});

describe('template surrounds', () => {
  const tenant = { displayName: 'Shop', senderIdentification: 'Shop Ltd, 1 Main St' };
  it('refuses a file block anywhere, whitespace-tolerant, and counts them', () => {
    assert.equal(templateSurroundsConflict({ subject: 'x', bodyText: 'a {{ swenlly : file 1}}' }, tenant), 'template_has_file_block');
    assert.equal(templateSurroundsConflict({ subject: '{{swenlly:x}}', bodyText: 'a' }, tenant), 'template_has_file_block');
    assert.equal(countFileBlocks('{{swenlly:a}} {{ swenlly :b}}'), 2);
  });
  it('refuses an opt-out line and a copy of the sender identification', () => {
    assert.equal(templateSurroundsConflict({ subject: 'x', bodyText: 'להסרה מהרשימה השיבו' }, tenant), 'template_has_optout');
    assert.equal(templateSurroundsConflict({ subject: 'x', bodyText: 'Shop Ltd, 1 Main St' }, tenant), 'template_has_sender_identity');
  });
  it('QA Low: other wordings of an opt-out instruction are refused, pointed text and look-alikes included; plain talk of removal is not', () => {
    const refused = (bodyText: string) => templateSurroundsConflict({ subject: 'x', bodyText }, tenant);
    for (const text of ['להסרה שלחו מייל ריק', 'להסרה, שלחו לנו מייל ריק', 'לביטול הרישום לחצו כאן', 'לְהַסָּרָה שִׁלְחוּ מייל', 'To unsubscribe reply STOP',
      'opt-out any time', 'להסר\u200Bה שלחו מייל']) {
      assert.equal(refused(text), 'template_has_optout', text);
    }
    assert.equal(refused('הסרנו את המחירים הישנים מהחנות, שלחו לנו הזמנה'), null, 'a removal word without an instruction to the reader is content');
  });
  it('accepts plain text and strips a leading advertising label', () => {
    assert.equal(templateSurroundsConflict({ subject: 'x', bodyText: 'שלום, מבצע השבוע' }, tenant), null);
    assert.equal(stripAdvertisingLabel('  נושא ').length > 0, true);
  });
});

describe('test-send caps (R3)', () => {
  const at = new Date('2026-06-10T09:00:00Z');
  const mins = (n: number) => new Date(at.getTime() - n * 60_000);
  it('pins the caps at 10 per day and 5 per hour', () => {
    assert.equal(TEST_SEND_PER_DAY, 10);
    assert.equal(TEST_SEND_PER_HOUR, 5);
  });
  it('allows 4, refuses the 6th inside an hour, and says when the oldest slot frees', () => {
    assert.equal(evaluateLimit({ requestedAt: [10, 20, 30, 40].map(mins) }, at).limited, false);
    const r = evaluateLimit({ requestedAt: [50, 40, 30, 20, 10].map(mins) }, at);
    assert.ok(r.limited && r.scope === 'hour');
    assert.equal(r.limited && r.retryAfterMinutes, 10);
  });
  it('a request older than an hour no longer counts toward the hour cap', () => {
    assert.equal(evaluateLimit({ requestedAt: [61, 40, 30, 20, 10].map(mins) }, at).limited, false);
  });
  it('refuses the 11th in a Jerusalem day and the day cap wins over the hour cap', () => {
    const spread = [200, 180, 160, 140, 120, 100, 80, 70, 60, 5].map(mins).sort((a, b) => a.getTime() - b.getTime());
    const r = evaluateLimit({ requestedAt: spread }, at);
    assert.ok(r.limited && r.scope === 'day');
  });
  it('the day rolls over at Asia/Jerusalem midnight, not UTC', () => {
    // 21:30Z on 9 June is 00:30 on 10 June in Jerusalem (UTC+3): a new day already.
    const justAfter = new Date('2026-06-09T21:30:00Z');
    assert.equal(dayStart(justAfter).toISOString(), '2026-06-09T21:00:00.000Z');
    const before = new Date('2026-06-09T20:30:00Z');
    assert.equal(dayStart(before).toISOString(), '2026-06-08T21:00:00.000Z');
    const ten = Array.from({ length: 10 }, (_, i) => new Date(Date.UTC(2026, 5, 9, 12 + (i % 6), i)));
    assert.equal(evaluateLimit({ requestedAt: ten }, justAfter).limited, false);
  });
});

describe('review digests', () => {
  const b = { id: 'i', contentVersion: 1, subject: 's', bodyText: 'b', bodyHtml: null, audienceKind: 'all' as const, audienceGroupId: null, audienceMembershipVersion: null as number | null, identity: { name: 'n', line: 'l', extra: '' } };
  it('every broadcast field moves the digest', () => {
    const base = broadcastSendDigest(b);
    const variants = [
      { ...b, id: 'j' }, { ...b, contentVersion: 2 }, { ...b, subject: 't' }, { ...b, bodyText: 'c' },
      { ...b, bodyHtml: 'h' }, { ...b, audienceKind: 'group' as const, audienceGroupId: 'g' }, { ...b, audienceKind: null }, { ...b, audienceKind: 'group' as const, audienceGroupId: 'g', audienceMembershipVersion: 3 },
      { ...b, audienceKind: 'group' as const, audienceGroupId: 'g', audienceMembershipVersion: 4 },
      { ...b, identity: { ...b.identity, name: 'm' } }, { ...b, identity: { ...b.identity, line: 'k' } }, { ...b, identity: { ...b.identity, extra: 'e' } },
    ];
    for (const v of variants) assert.notEqual(broadcastSendDigest(v), base);
    assert.equal(broadcastSendDigest({ ...b }), base);
  });
  it('digest kinds never collide on the same fields', () => {
    assert.notEqual(templateSaveDigest({ id: 'a', contentVersion: 1, name: 'n', subject: 's', bodyText: 'b' }),
      templateSaveDigest({ id: 'a', contentVersion: 1, name: 'n', subject: 's', bodyText: 'c' }));
    assert.notEqual(groupSaveDigest({ id: 'a', name: 'x' }), groupSaveDigest({ id: 'a', name: 'y' }));
  });
  it('the membership digest binds ids (order-free) and the resolved effect', () => {
    const effect = { added: 1, alreadyIn: 0, removed: 0, notIn: 0, addActive: 1, addPending: 0 };
    const d = groupMembershipDigest({ groupId: 'g', add: ['a', 'b'], remove: [], effect });
    assert.equal(groupMembershipDigest({ groupId: 'g', add: ['b', 'a'], remove: [], effect }), d);
    assert.notEqual(groupMembershipDigest({ groupId: 'g', add: ['a'], remove: [], effect }), d);
    assert.notEqual(groupMembershipDigest({ groupId: 'g', add: ['a', 'b'], remove: [], effect: { ...effect, added: 2 } }), d);
  });
  it('digestMatches rejects malformed, missing and unequal values', () => {
    const d = groupSaveDigest({ id: 'a', name: 'x' });
    assert.equal(digestMatches(d, d), true);
    for (const bad of [undefined, null, 5, '', d.toUpperCase(), d.slice(1), 'z'.repeat(64)]) assert.equal(digestMatches(bad, d), false);
    assert.equal(digestMatches('0'.repeat(64), d), false);
  });
});

describe('L-5 lint normalisation', () => {
  it('strips invisible and format characters and applies NFKC', () => {
    assert.equal(normaliseForLint('{{sw\u200Benlly:'), '{{swenlly:');
    assert.equal(normaliseForLint('\uFEFFa\u2060b\u00ADc'), 'abc');
    assert.equal(normaliseForLint('｛｛swenlly:'), '{{swenlly:');
    assert.equal(countFileBlocks(normaliseForLint('｛｛ swenlly :x｝｝')), 1);
    assert.equal(normaliseForLint('שלום עולם'), 'שלום עולם');
  });
});
