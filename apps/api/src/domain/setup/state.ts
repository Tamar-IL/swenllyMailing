/**
 * apps/api/src/domain/setup/state.ts — the setup-state derivation (FT-2 Phase 3, doc 20 section 5).
 *
 * PURE. Setup progress is never stored as a flag: `v_setup_state` returns raw counts of the owner's own
 * events, the owner's stored skip choices are passed in, and `now` comes from the injected clock. The
 * owner's manual screens and the assistant's `get_setup_state` (Phase 4) both call `deriveSetupState`,
 * so the two paths cannot disagree.
 *
 * Precedence for one step: done, then expired (recipients only), then skipped, then in_progress, then
 * not_started. A skipped step shows `skipped` until its done condition becomes true. An EXPIRED list
 * outranks a skip made BEFORE the expiry (the step is re-opened, doc 20 N6), but a skip the owner makes AFTER
 * the list expired is honoured (critic 77 P3-S1): the owner has seen the expiry and chose to move on.
 *
 * Step 1 (recipients) is done by ANY of: a list whose invitations were started, or any ACTIVE non-test subscriber, however
 * they joined (founder F-H: an email sign-up is a recipient the owner already has). A list that is only SAVED is `in_progress`:
 * nobody on it was asked yet, and nobody can receive anything.
 * ONE CLOCK: a held list past its `ready_expires_at` is expired on the injected clock, before the sweep runs.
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
  /** F-H: ACTIVE, non-test subscribers by any route (sign-up, import, manual add). */
  activeSubscribersCount: number;
  /** Saved lists still in status `ready` (held); `recipientsReadyExpiresAt` is the latest of their deletion dates. */
  recipientsReadyCount: number;
  recipientsOpenBatchId: string | null;
  /** The saved list that was not sent yet, and how many of those the owner already clicked and that wait for OUR approval. */
  recipientsHeldBatchId?: string | null;
  recipientsAskedCount?: number;
  testPendingId: string | null;
  testPendingSent: boolean | null;
  testPendingSentTo: string | null;
  testConfirmedTo: string | null;
};

/** The owner's stored skip: the step and when they chose it (the injected clock). */
export type SetupSkip = { step: SetupStep; at: Date };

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
  /**
   * Template, while done: the name of the most recently owner-saved template. Null otherwise.
   * OWNER-AUTHORED TEXT (doc 20 O2/M3): it is the owner's own words and may carry an injection attempt.
   * The Phase 4 assistant tool must label it `OwnerAuthoredText` (tokenised) or leave it out; it must never
   * reach the model as a bare string. The projection for that tool is `toAssistantSetup` (below).
   */
  latestName: string | null;
  /** Recipients, while done: ACTIVE non-test subscribers. A sign-up-only tenant is done with `savedCount` null. */
  activeSubscribers: number | null;
  /** Recipients: the live staged batch the owner can continue (resume). Null when there is none. */
  openBatchId: string | null;
  /** Recipients: a saved list whose invitations did not go out, and whether it waits for our approval of the account. */
  held: { batchId: string | null; waitingForApproval: boolean } | null;
  /** Test email: a test that is queued or sent and not yet confirmed or failed (resume). Null otherwise. */
  pendingTest: { id: string; status: 'queued' | 'sent'; sentTo: string | null } | null;
  /** Test email, while done: the address the latest CONFIRMED test was sent to. Null when unknown. */
  confirmedTo: string | null;
};

export const SETUP_MODES = ['assistant', 'manual'] as const;
export type SetupMode = (typeof SETUP_MODES)[number];
export const isSetupMode = (v: unknown): v is SetupMode => typeof v === 'string' && (SETUP_MODES as readonly string[]).includes(v);

/** The one rule (doc 20 section 5): the stored choice, defaulting to 'assistant', and 'manual' when the assistant is not effectively enabled. */
export const effectiveSetupMode = (lastMode: SetupMode | null, assistantEnabled: boolean): SetupMode =>
  assistantEnabled ? (lastMode ?? 'assistant') : 'manual';

export type SetupState = {
  steps: SetupStepState[];
  total: number;
  /** Steps that are `done` or `skipped`: what the header "2 מתוך 4" counts (doc 21 2.3). */
  completedCount: number;
  complete: boolean;
  /** The first step, in order, that is neither done nor skipped; null when complete. */
  nextStep: SetupStep | null;
  /** Can an import be committed right now (`IMPORT_COMMIT_ENABLED`)? Set by the route; the expired copy depends on it. */
  commitAvailable?: boolean;
  /** The mode the setup screen opens in. 'manual' whenever the assistant is not effectively enabled, whatever is stored. Set by the route. */
  mode?: SetupMode;
  /** What the owner last chose; null when they never did. Kept even while the assistant is off, so it takes effect again when it is back. */
  lastMode?: SetupMode | null;
};

type Rule = { done: number; lists: number; expired: number; expiredAt: Date | null; inProgress: boolean };

/** Latest of the two instants, ignoring nulls. */
const later = (a: Date | null, b: Date | null): Date | null => (a && b ? (a.getTime() >= b.getTime() ? a : b) : (a ?? b));

function rule(step: SetupStep, f: SetupFacts, now: Date): Rule {
  switch (step) {
    case 'recipients': {
      // A held list whose deletion date has passed is already gone as far as the owner is concerned (commit
      // answers 409), so on the injected clock it is expired, not done, whether or not the sweep has run.
      const lapsed = f.recipientsReadyCount > 0 && f.recipientsReadyExpiresAt !== null
        && f.recipientsReadyExpiresAt.getTime() <= now.getTime();
      const lists = f.recipientsDoneCount - f.recipientsReadyCount;
      return {
        // F-H: any active subscriber is a list the owner already has.
        done: lists + f.activeSubscribersCount, lists,
        // The only saved list having been purged leaves done = 0 and expired > 0: `expired`, never `not_started`.
        // A newer list that is still held is the answer to an older one that ran out.
        expired: f.recipientsReadyCount > 0 && !lapsed ? 0 : f.recipientsExpiredCount + (lapsed ? f.recipientsReadyCount : 0),
        expiredAt: later(f.recipientsExpiredAt, lapsed ? f.recipientsReadyExpiresAt : null),
        inProgress: (f.recipientsReadyCount > 0 && !lapsed) || (f.recipientsStagedExpiresAt !== null && f.recipientsStagedExpiresAt.getTime() > now.getTime()),
      };
    }
    case 'groups':
      return { done: f.groupsDoneCount, lists: 0, expired: 0, expiredAt: null, inProgress: f.groupsPendingCount > 0 };
    case 'template':
      return { done: f.templatesDoneCount, lists: 0, expired: 0, expiredAt: null, inProgress: f.templatesPendingCount > 0 };
    case 'test_email':
      return { done: f.testDoneCount, lists: 0, expired: 0, expiredAt: null, inProgress: f.testPendingCount > 0 };
  }
}

export function deriveSetupState(facts: SetupFacts, ctx: { now: Date; skips: readonly SetupSkip[] }): SetupState {
  const skippedAt = new Map<SetupStep, Date>(ctx.skips.map((k) => [k.step, k.at]));
  const steps = SETUP_STEPS.map((step): SetupStepState => {
    const r = rule(step, facts, ctx.now);
    const skip = skippedAt.get(step);
    // A skip made after the expiry is honoured; one made before it does not hide the expiry (doc 20 N6).
    const skipHonoured = skip !== undefined && (r.expired === 0 || (r.expiredAt !== null && skip.getTime() >= r.expiredAt.getTime()));
    const status: SetupStatus =
      r.done > 0 ? 'done'
      : r.expired > 0 && !skipHonoured ? 'expired'
      : skip !== undefined ? 'skipped'
      : r.inProgress ? 'in_progress'
      : 'not_started';
    const recipients = step === 'recipients';
    const heldNow = recipients && facts.recipientsReadyCount > 0 && facts.recipientsReadyExpiresAt !== null && facts.recipientsReadyExpiresAt.getTime() > ctx.now.getTime();
    const savedLists = recipients && ((status === 'done' && r.lists > 0) || (status === 'in_progress' && heldNow));
    return {
      step, status, count: r.done,
      readyExpiresAt: heldNow ? facts.recipientsReadyExpiresAt!.toISOString() : null,
      expiredAt: status === 'expired' && r.expiredAt ? r.expiredAt.toISOString() : null,
      savedCount: savedLists ? facts.recipientsSavedTotal : null,
      confirmedCount: savedLists ? facts.recipientsConfirmedTotal : null,
      latestName: step === 'template' && status === 'done' ? facts.templatesLatestName : null,
      activeSubscribers: recipients && status === 'done' ? facts.activeSubscribersCount : null,
      openBatchId: recipients && facts.recipientsStagedExpiresAt !== null && facts.recipientsStagedExpiresAt.getTime() > ctx.now.getTime()
        ? facts.recipientsOpenBatchId : null,
      held: heldNow ? { batchId: facts.recipientsHeldBatchId ?? null, waitingForApproval: (facts.recipientsAskedCount ?? 0) > 0 } : null,
      pendingTest: step === 'test_email' && facts.testPendingId !== null
        ? { id: facts.testPendingId, status: facts.testPendingSent ? 'sent' : 'queued', sentTo: facts.testPendingSentTo }
        : null,
      confirmedTo: step === 'test_email' && status === 'done' ? facts.testConfirmedTo : null,
    };
  });
  const completedCount = steps.filter((s) => s.status === 'done' || s.status === 'skipped').length;
  const next = steps.find((s) => s.status !== 'done' && s.status !== 'skipped');
  return { steps, total: steps.length, completedCount, complete: completedCount === steps.length, nextStep: next?.step ?? null };
}

/**
 * The projection the Phase 4 assistant tool `get_setup_state` returns (critic 77 P3-S4): enums, counts and booleans
 * only. No string field leaves here, so owner-authored text (`latestName`) and addresses (`sentTo`, `confirmedTo`)
 * never reach the model. A test asserts the output holds no string other than the closed enums.
 */
export type AssistantSetup = {
  steps: { step: SetupStep; status: SetupStatus; count: number; hasOpenBatch: boolean; hasPendingTest: boolean }[];
  completedCount: number; total: number; complete: boolean; nextStep: SetupStep | null;
};
export const toAssistantSetup = (s: SetupState): AssistantSetup => ({
  steps: s.steps.map((x) => ({ step: x.step, status: x.status, count: x.count, hasOpenBatch: x.openBatchId !== null, hasPendingTest: x.pendingTest !== null })),
  completedCount: s.completedCount, total: s.total, complete: s.complete, nextStep: s.nextStep,
});
