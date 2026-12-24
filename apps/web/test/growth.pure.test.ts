/**
 * apps/web/test/growth.pure.test.ts — the rules of the growth screens that need no DOM.
 */
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { MAX_DELAY_MINUTES, delayLabel, joinDelay, emptyTrigger, splitDelay, triggerProblem } from '../src/components/automation.tsx';
import { draftFromRule, emptyRule, newCondition, toRule } from '../src/components/ruleBuilder.tsx';
import { axisTop, bucketLabel } from '../src/lib/reports.ts';
import { RECIPES } from '../src/i18n/heFlows.ts';
import { droppedSentences } from '../src/components/automationCopies.tsx';
import { kitTexts } from '../src/pages/SignupKit.tsx';
import { QUIET, mailtoButtonHtml, mailtoLink, qrMatrix, qrSvg } from '../src/lib/qr.ts';
import { newSet, type ConditionDraft, type RuleDraft } from '../src/lib/rules.ts';
import type { GroupRule } from '../src/lib/api.ts';

describe('delays', () => {
  it('reads as a person would say it, counted from the trigger', () => {
    assert.equal(delayLabel(0), 'מיד');
    assert.equal(delayLabel(1), 'אחרי דקה');
    assert.equal(delayLabel(1440), 'אחרי יום');
    assert.equal(delayLabel(2880), 'אחרי יומיים');
    assert.equal(delayLabel(3 * 1440), 'אחרי 3 ימים');
    assert.equal(delayLabel(120), 'אחרי שעתיים');
    assert.equal(delayLabel(1500), 'אחרי יום ושעה');
  });
  it('splits into the largest exact unit and joins back', () => {
    for (const m of [0, 5, 60, 90, 1440, 4320, 1500]) {
      const s = splitDelay(m);
      assert.equal(joinDelay(String(s.amount), s.unit), m);
    }
  });
  it('refuses what the server would refuse', () => {
    for (const bad of ['', '-1', '1.5', 'x']) assert.equal(joinDelay(bad, 'days'), null, bad);
    assert.equal(joinDelay('365', 'days'), MAX_DELAY_MINUTES);
    assert.equal(joinDelay('366', 'days'), null);
  });
  it('a group or file trigger is complete only once its target is chosen', () => {
    assert.equal(triggerProblem({ ...emptyTrigger, kind: 'subscribed', groupId: '', fileId: '' }), null);
    assert.notEqual(triggerProblem({ ...emptyTrigger, kind: 'joined_group', groupId: '', fileId: 'f' }), null);
    assert.notEqual(triggerProblem({ ...emptyTrigger, kind: 'file_requested', groupId: 'g', fileId: '' }), null);
  });
  it('every recipe is complete: messages with nothing left to fill in, and paths that point at a condition before them', () => {
    assert.equal(new Set(RECIPES.map((r) => r.key)).size, RECIPES.length);
    for (const r of RECIPES) {
      const seen = new Set<string>();
      for (const s of r.steps) {
        if (s.kind === 'message') {
          assert.ok(s.subject!.trim() && s.bodyText!.trim());
          assert.doesNotMatch(`${s.subject}${s.bodyText}`, /[[\]{}]|כתבו כאן/);
        }
        if (s.in) assert.ok(seen.has(s.in.ref), r.key);
        if (s.ref) seen.add(s.ref);
      }
      assert.ok(r.steps.some((s) => s.kind !== 'check'));
    }
  });
});

describe('smart group rules', () => {
  const one = (c: ConditionDraft): RuleDraft => ({ match: 'any', sets: [newSet([c])] });
  it('is not a rule until every condition is filled', () => {
    assert.ok(toRule(emptyRule()));
    for (const kind of ['group', 'broadcast'] as const) assert.equal(toRule(one(newCondition(kind))), null, kind);
    assert.equal(toRule(one({ ...newCondition('joined'), days: '0' })), null);
    assert.equal(toRule(one({ ...newCondition('mailed'), days: '3651' })), null);
  });
  it('a saved rule survives a round trip through the form, "any file" included', () => {
    const rule: GroupRule = { match: 'any', conditions: [
      { kind: 'joined', op: 'before', days: 90 }, { kind: 'group', op: 'not_in', groupId: 'g1' },
      { kind: 'broadcast', op: 'received', broadcastId: 'b1' }, { kind: 'source', op: 'is', value: 'import' },
      { kind: 'file', op: 'not_requested', fileId: null },
    ] };
    assert.deepEqual(toRule(draftFromRule(rule)), rule);
  });
});

describe('reports and copies', () => {
  it('the axis top is a round number at or above the largest month', () => {
    assert.equal(axisTop(0), 4);
    assert.equal(axisTop(7), 8);
    assert.equal(axisTop(11), 20);
    assert.equal(axisTop(350), 400);
    assert.equal(axisTop(1000), 1000);
    assert.equal(axisTop(5), 6);
  });
  it('names a month in Hebrew', () => assert.equal(bucketLabel({ from: '2026-01-01', to: '2026-01-31' }, 'month'), 'ינו׳ 2026'));
  it('tells the owner what a copy left out, and says nothing when nothing was', () => {
    assert.deepEqual(droppedSentences({ droppedFiles: 0, droppedConditions: 0 }), []);
    const out = droppedSentences({ droppedFiles: 2, droppedConditions: 1 });
    assert.equal(out.length, 2);
    assert.match(out[0]!, /שני קטעי קבצים/);
  });
});

describe('signup kit', () => {
  it('the mailto payload is ASCII', () => {
    const link = mailtoLink('join-shop@mg.example', 'הצטרפות לרשימה');
    assert.ok(link.startsWith('mailto:join-shop@mg.example?subject=%D7'));
    assert.match(link, /^[\x21-\x7e]+$/);
  });
  it('the QR matrix has its three finder patterns and the SVG a quiet zone', () => {
    const m = qrMatrix('mailto:a@b.example');
    const n = m.length;
    assert.equal((n - 17) % 4, 0);
    for (const [r, c] of [[0, 0], [0, n - 7], [n - 7, 0]] as const) {
      assert.ok(m[r]!.slice(c, c + 7).every(Boolean), `finder at ${r},${c}`);
      assert.ok(m[r + 3]![c + 3]);
      assert.ok(!m[r + 1]![c + 1]);
    }
    assert.ok(qrSvg('mailto:a@b.example').includes(`viewBox="0 0 ${n + QUIET * 2} ${n + QUIET * 2}"`));
  });
  it('the website button escapes what it is given', () => {
    const html = mailtoButtonHtml('a@b.example', 'x', 'a"<b>&');
    assert.ok(html.includes('a&quot;&lt;b&gt;&amp;'));
    assert.ok(!html.includes('<b>'));
    assert.ok(html.includes('href="mailto:a@b.example?subject=x"'));
  });
  it('every ready text carries the list name and the address', () => {
    for (const t of kitTexts('חנות', 'j@x.example')) {
      assert.ok(t.text.includes('חנות') && t.text.includes('j@x.example'), t.key);
    }
  });
});
