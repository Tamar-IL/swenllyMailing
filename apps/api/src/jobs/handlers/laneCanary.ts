/**
 * apps/api/src/jobs/handlers/laneCanary.ts — the `lane_canary` job kind, scheduled by
 * `jobs/worker.ts`'s window-keyed scheduler exactly like the four (five) retention purges. All
 * the logic lives in `domain/delivery/canary.ts`; this is the thin adapter from "a job ran" to
 * "run the canaries", matching `jobs/handlers/purge.ts`'s own shape.
 */
import type { JobHandler } from '../worker.ts';
import { runLaneCanaries, type CanaryDeps } from '../../domain/delivery/canary.ts';

export function laneCanaryHandler(deps: CanaryDeps): JobHandler {
  return async () => {
    const results = await runLaneCanaries(deps);
    const summary = Object.fromEntries(results.map((r) => [r.laneId, r.outcome.status]));
    deps.logger.info({ summary }, 'delivery.lane_canary_ran');
  };
}
