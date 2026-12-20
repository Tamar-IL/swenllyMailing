/** apps/api/src/domain/assistant/runtime.ts — assembles the assistant's runtime from config and the ports (called by app.ts). */
import type { Config } from '../../config.ts';
import type { Db } from '../../db/pool.ts';
import type { Clock } from '../../lib/clock.ts';
import type { Logger } from '../../lib/logger.ts';
import type { LlmPort } from '../../ports/llm.ts';
import { createGateway } from './gateway.ts';
import { conversationModelKey } from '../../lib/assistantConfig.ts';
import type { LoopDeps } from './loop.ts';
import type { CapacityGate } from '../setup/commitGate.ts';
import type { ServiceConfig } from './service.ts';

export type AssistantRuntime = {
  enabled: boolean; service: ServiceConfig; loop: LoopDeps;
  /** What the owner is told about where the conversation goes (doc 20 section 6.8); never a secret. */
  providerRetention: { provider: 'fake' | 'openai'; zdr: boolean; region: 'us' | 'eu' };
};

export function createAssistantRuntime(o: { config: Config; db: Db; clock: Clock; llm: LlmPort;
  /** The commit predicate (import/service.ts `makeCommitGate`), required so it cannot be left unwired: absent it the model is told nothing true. */
  commitGate: (tenantId: string) => Promise<CapacityGate>;
  /** The app logger, required so the loop's `log` cannot be left unwired (it was: its events went nowhere). */
  logger: Logger }): AssistantRuntime {
  const a = o.config.assistant;
  const gateway = createGateway(o.llm, { model: a.models.setup.model, effort: a.models.setup.effort, draft: a.models.draft, maxOutputTokens: a.maxOutputTokens, priceTable: a.priceTable,
    providerIdKeys: a.providerIdKeys, providerIdCurrentKeyId: a.providerIdCurrentKeyId });
  return {
    enabled: a.enabled,
    service: { ownerMessageMaxChars: a.ownerMessageMaxChars, turnsPerHour: a.turnsPerHour, turnDeadlineMs: a.turnDeadlineMs, watchdogGraceMs: a.watchdogGraceMs,
      setupFloorMicros: a.setupFloorMicros, model: conversationModelKey(a.models), providerProject: a.openai.projectId ?? 'fake', providerIdKeyId: a.providerIdCurrentKeyId ?? 'fake', providerIdKeyIds: Object.keys(a.providerIdKeys) },
    loop: { db: o.db, clock: o.clock, gateway, log: loopLog(o.logger),
      cfg: { enabled: a.enabled, platformDailyBudgetMicros: a.platformDailyBudgetMicros, maxLlmCalls: 8, cancelPollMs: 1000 },
      env: { clock: o.clock, platformMailDomain: o.config.platformMailDomain, linkAllowlist: o.config.broadcast.linkAllowlist,
        attachmentMaxBytes: o.config.limits.attachmentMaxBytes, reservedGroupWords: o.config.imports.groupReservedWords,
        commitGate: o.commitGate } },
    providerRetention: { provider: o.llm.provider, zdr: a.providerZdr, region: a.openai.baseUrl.includes('eu.') ? 'eu' : 'us' },
  };
}

/**
 * The loop's `log` sink. Its lines carry only an event name, an error class name, a code or a count (loop.ts), never a recipient,
 * a message or a provider body (INV-AI-2); this adapter forwards the fields as given and the app logger's redaction still applies.
 */
export function loopLog(logger: Logger): NonNullable<LoopDeps['log']> {
  return (line) => {
    const { event, ...fields } = line;
    const level = event === 'assistant.turn_crashed' || event === 'assistant.loop_failed' ? 'error' : 'warn';
    logger[level](fields, String(event));
  };
}
