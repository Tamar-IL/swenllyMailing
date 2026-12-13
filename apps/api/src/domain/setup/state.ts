/**
 * apps/api/src/domain/setup/state.ts — the setup-state derivation (FT-2 Phase 3, doc 20 section 5).
 *
 * PURE. Setup progress is never stored as a flag: `v_setup_state` returns raw counts of the owner's own
 * events, the owner's stored skip choices are passed in, and `now` comes from the injected clock. The
 * owner's manual screens and the assistant's `get_setup_state` (Phase 4) both call `deriveSetupState`,
 * so the two paths cannot disagree.
 *
 * Precedence for one step: done, then expired (recipients only), then skipped, then in_progress, then
 * not_started. A skipped step shows `skipped` until its done condition becomes true; an EXPIRED list
 * outranks a stored skip because the step is re-opened (doc 20 N6).
 */

export const SETUP_STEPS = ['recipients', 'groups', 'template', 'test_email'] as const;
export type SetupStep = (typeof SETUP_STEPS)[number];
export const isSetupStep = (v: unknown): v is SetupStep => typeof v === 'string' && (SETUP_STEPS as readonly string[]).includes(v);

export type SetupStatus = 'done' | 'in_progress' | 'skipped' | 'expired' | 'not_started';

/** Raw facts, exactly the columns of `v_setup_state`. No timestamps beyond the two the table compares. */
export type SetupFacts = {
  recipientsDoneCount: number;
  recipientsExpiredCount: number;
  recipientsStagedExpiresAt: Date | null;
  recipientsReadyExpiresAt: Date | null;
  groupsDoneCount: number;
  groupsPendingCount: number;
  templatesDoneCount: number;
  templatesPendingCount: number;
  draftsCount: number;
  testDoneCount: number;
  testPendingCount: number;
  recipientsSavedTotal: number;
  recipientsConfirmedTotal: number;
  recipientsExpiredAt: Date | null;
  templatesLatestName: string | null;
};

export type SetupStepState = {
  step: SetupStep;
  status: SetupStatus;
  /** How many of the owner's records satisfy the step (saved lists, groups, templates, confirmed tests). */
  count: number;
  /** Recipients only: when a held ("ready") list is deleted, so the screen can say so. Null otherwise. */
  readyExpiresAt: string | null;
  /** Status `expired` only: when the purge deleted the list. Null otherwise. */
  expiredAt: string | null;
  /** Recipients, while done: people on the saved list(s) and how many of them confirmed. Stays true once fully sent. Null otherwise. */
  savedCount: number | null;
  confirmedCount: number | null;
  /** Template, while done: the name of the most recently owner-saved template. Null otherwise. */
  latestName: string | null;
};

export type SetupState = {
  steps: SetupStepState[];
  total: number;
  /** Steps that are `done` or `skipped`: what the header "2 מתוך 4" counts (doc 21 2.3). */
  completedCount: number;
  complete: boolean;
  /** The first step, in order, that is neither done nor skipped; null when complete. */
  nextStep: SetupStep | null;
};

type Rule = { done: number; expired: number; inProgress: boolean };

function rule(step: SetupStep, f: SetupFacts, now: Date): Rule {
  switch (step) {
    case 'recipients':
      // Done needs a batch the owner saved that is still held or sent. The only such batch having been
      // purged leaves done = 0 and expired > 0: the step is `expired`, never silently `not_started`.
      return {
        done: f.recipientsDoneCount, expired: f.recipientsExpiredCount,
        inProgress: f.recipientsStagedExpiresAt !== null && f.recipientsStagedExpiresAt.getTime() > now.getTime(),
      };
    case 'groups':
      return { done: f.groupsDoneCount, expired: 0, inProgress: f.groupsPendingCount > 0 };
    case 'template':
      return { done: f.templatesDoneCount, expired: 0, inProgress: f.templatesPendingCount > 0 || f.draftsCount > 0 };
    case 'test_email':
      return { done: f.testDoneCount, expired: 0, inProgress: f.testPendingCount > 0 };
  }
}

export function deriveSetupState(facts: SetupFacts, ctx: { now: Date; skippedSteps: readonly SetupStep[] }): SetupState {
  const skipped = new Set<SetupStep>(ctx.skippedSteps);
  const steps = SETUP_STEPS.map((step): SetupStepState => {
    const r = rule(step, facts, ctx.now);
    const status: SetupStatus =
      r.done > 0 ? 'done'
      : r.expired > 0 ? 'expired'
      : skipped.has(step) ? 'skipped'
      : r.inProgress ? 'in_progress'
      : 'not_started';
    const doneRecipients = step === 'recipients' && status === 'done';
    return {
      step, status, count: r.done,
      readyExpiresAt: doneRecipients && facts.recipientsReadyExpiresAt ? facts.recipientsReadyExpiresAt.toISOString() : null,
      expiredAt: status === 'expired' && facts.recipientsExpiredAt ? facts.recipientsExpiredAt.toISOString() : null,
      savedCount: doneRecipients ? facts.recipientsSavedTotal : null,
      confirmedCount: doneRecipients ? facts.recipientsConfirmedTotal : null,
      latestName: step === 'template' && status === 'done' ? facts.templatesLatestName : null,
    };
  });
  const completedCount = steps.filter((s) => s.status === 'done' || s.status === 'skipped').length;
  const next = steps.find((s) => s.status !== 'done' && s.status !== 'skipped');
  return { steps, total: steps.length, completedCount, complete: completedCount === steps.length, nextStep: next?.step ?? null };
}
