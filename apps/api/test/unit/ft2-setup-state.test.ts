/**
 * FT-2 Phase 3 — the pure setup-state derivation (doc 20 section 5). One test per row of the table, each
 * with the near-miss that must NOT satisfy the step (a control is shown to refuse), on a fixed clock.
 */
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { deriveSetupState, isSetupStep, SETUP_STEPS, type SetupFacts, type SetupStep } from '../../src/domain/setup/state.ts';

const NOW = new Date('2026-12-13T09:00:00.000Z');
const LATER = new Date(NOW.getTime() + 3_600_000);
const EARLIER = new Date(NOW.getTime() - 3_600_000);
const none: SetupFacts = {
  recipientsDoneCount: 0, recipientsExpiredCount: 0, recipientsStagedExpiresAt: null, recipientsReadyExpiresAt: null,
  groupsDoneCount: 0, groupsPendingCount: 0, templatesDoneCount: 0, templatesPendingCount: 0, draftsCount: 0,
  testDoneCount: 0, testPendingCount: 0,
  recipientsSavedTotal: 0, recipientsConfirmedTotal: 0, recipientsExpiredAt: null, templatesLatestName: null,
};
const status = (facts: Partial<SetupFacts>, step: SetupStep, skipped: SetupStep[] = []) =>
  deriveSetupState({ ...none, ...facts }, { now: NOW, skippedSteps: skipped }).steps.find((s) => s.step === step)!.status;

describe('setup state: the four steps, in order', () => {
  it('a tenant with no records has four not_started steps, none complete, next is recipients', () => {
    const s = deriveSetupState(none, { now: NOW, skippedSteps: [] });
    assert.deepEqual(s.steps.map((x) => [x.step, x.status]), SETUP_STEPS.map((x) => [x, 'not_started']));
    assert.equal(s.completedCount, 0); assert.equal(s.complete, false); assert.equal(s.nextStep, 'recipients'); assert.equal(s.total, 4);
  });

  it('1 recipients: done only on a saved list; a staged list is in_progress while unexpired and not_started once past', () => {
    assert.equal(status({ recipientsDoneCount: 1 }, 'recipients'), 'done');
    assert.equal(status({ recipientsStagedExpiresAt: LATER }, 'recipients'), 'in_progress');
    assert.equal(status({ recipientsStagedExpiresAt: EARLIER }, 'recipients'), 'not_started', 'a staged list past its 72 h is not progress');
    assert.equal(status({ recipientsStagedExpiresAt: NOW }, 'recipients'), 'not_started', 'the boundary is exclusive: expires_at > now');
  });
  it('1 recipients: the only qualifying batch purged is `expired`, re-opened; another qualifying batch keeps it done', () => {
    assert.equal(status({ recipientsExpiredCount: 1 }, 'recipients'), 'expired');
    assert.equal(status({ recipientsExpiredCount: 1, recipientsDoneCount: 1 }, 'recipients'), 'done');
    assert.equal(status({ recipientsExpiredCount: 1 }, 'recipients', ['recipients']), 'expired', 'an expired list outranks a stored skip');
  });
  it('1 recipients: readyExpiresAt is reported only while the step is done', () => {
    const f = { ...none, recipientsDoneCount: 1, recipientsReadyExpiresAt: LATER };
    assert.equal(deriveSetupState(f, { now: NOW, skippedSteps: [] }).steps[0]!.readyExpiresAt, LATER.toISOString());
    assert.equal(deriveSetupState({ ...f, recipientsDoneCount: 0 }, { now: NOW, skippedSteps: [] }).steps[0]!.readyExpiresAt, null);
  });

  it('2 groups: done on an owner-saved group; an unsaved assistant proposal is only in_progress', () => {
    assert.equal(status({ groupsDoneCount: 1 }, 'groups'), 'done');
    assert.equal(status({ groupsPendingCount: 1 }, 'groups'), 'in_progress');
    assert.equal(status({}, 'groups'), 'not_started');
  });

  it('3 template: done on an owner-saved template; an unsaved assistant one or a draft broadcast is in_progress', () => {
    assert.equal(status({ templatesDoneCount: 1 }, 'template'), 'done');
    assert.equal(status({ templatesPendingCount: 1 }, 'template'), 'in_progress');
    assert.equal(status({ draftsCount: 1 }, 'template'), 'in_progress');
    assert.equal(status({}, 'template'), 'not_started');
  });

  it('4 test_email: done only on a confirmed test; a sent-but-unconfirmed one is in_progress', () => {
    assert.equal(status({ testDoneCount: 1 }, 'test_email'), 'done');
    assert.equal(status({ testPendingCount: 1 }, 'test_email'), 'in_progress');
    assert.equal(status({}, 'test_email'), 'not_started');
  });
});

describe('setup state: details beside the status', () => {
  const step = (facts: Partial<SetupFacts>, i: number, skipped: SetupStep[] = []) => deriveSetupState({ ...none, ...facts }, { now: NOW, skippedSteps: skipped }).steps[i]!;
  it('expiredAt is carried only while the step is expired', () => {
    assert.equal(step({ recipientsExpiredCount: 1, recipientsExpiredAt: EARLIER }, 0).expiredAt, EARLIER.toISOString());
    assert.equal(step({ recipientsExpiredCount: 1, recipientsDoneCount: 1, recipientsExpiredAt: EARLIER }, 0).expiredAt, null, 'a new list made it done again');
    assert.equal(step({}, 0).expiredAt, null);
  });
  it('savedCount and confirmedCount are carried while recipients is done (a fully sent list keeps them), else null', () => {
    const d = step({ recipientsDoneCount: 1, recipientsSavedTotal: 40, recipientsConfirmedTotal: 31 }, 0);
    assert.deepEqual([d.savedCount, d.confirmedCount], [40, 31]);
    const e = step({ recipientsSavedTotal: 40, recipientsConfirmedTotal: 31 }, 0);
    assert.deepEqual([e.savedCount, e.confirmedCount], [null, null]);
    assert.equal(step({ recipientsDoneCount: 1, recipientsSavedTotal: 0, recipientsConfirmedTotal: 0 }, 0).confirmedCount, 0, 'zero is a number, not missing');
  });
  it('latestName is carried for the template step only, while done', () => {
    assert.equal(step({ templatesDoneCount: 1, templatesLatestName: 'ברכה' }, 2).latestName, 'ברכה');
    assert.equal(step({ templatesLatestName: 'ברכה' }, 2).latestName, null);
    assert.equal(step({ templatesDoneCount: 1, templatesLatestName: 'ברכה' }, 1).latestName, null);
  });
});

describe('setup state: skips', () => {
  it('a skipped step shows skipped, in every state short of done, and never skips another step', () => {
    for (const step of SETUP_STEPS) assert.equal(status({}, step, [step]), 'skipped');
    assert.equal(status({ groupsPendingCount: 1 }, 'groups', ['groups']), 'skipped', 'skipped outranks in_progress');
    assert.equal(status({}, 'template', ['groups']), 'not_started');
  });
  it('a skipped step becomes done when its done condition is met', () => {
    assert.equal(status({ groupsDoneCount: 1 }, 'groups', ['groups']), 'done');
    assert.equal(status({ testDoneCount: 1 }, 'test_email', ['test_email']), 'done');
  });
  it('skipped counts toward completion; expired and in_progress do not; complete means every step done or skipped', () => {
    const s = deriveSetupState({ ...none, groupsDoneCount: 1 }, { now: NOW, skippedSteps: ['recipients', 'template', 'test_email'] });
    assert.equal(s.complete, true); assert.equal(s.completedCount, 4); assert.equal(s.nextStep, null);
    const open = deriveSetupState({ ...none, groupsDoneCount: 1, recipientsExpiredCount: 1 }, { now: NOW, skippedSteps: ['recipients', 'template', 'test_email'] });
    assert.equal(open.complete, false); assert.equal(open.completedCount, 3); assert.equal(open.nextStep, 'recipients');
  });
  it('nextStep is the first open step in order, not the first not_started', () => {
    const s = deriveSetupState({ ...none, recipientsDoneCount: 1, groupsPendingCount: 1 }, { now: NOW, skippedSteps: [] });
    assert.equal(s.nextStep, 'groups');
  });
  it('isSetupStep admits exactly the four names', () => {
    for (const ok of SETUP_STEPS) assert.equal(isSetupStep(ok), true);
    for (const bad of ['Recipients', 'test-email', '', 'constructor', '__proto__', 1, null, undefined]) assert.equal(isSetupStep(bad), false);
  });
});
