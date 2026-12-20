/** apps/api/src/domain/assistant/runtime.ts — assembles the assistant's runtime from config and the ports (called by app.ts). */
import type { Config } from '../../config.ts';
import type { Db } from '../../db/pool.ts';
import type { Clock } from '../../lib/clock.ts';
import type { LlmPort } from '../../ports/llm.ts';
import { createGateway } from './gateway.ts';
import type { LoopDeps } from './loop.ts';
import { readCapacityGate } from '../import/service.ts';
import type { ServiceConfig } from './service.ts';

export type AssistantRuntime = {
  enabled: boolean; service: ServiceConfig; loop: LoopDeps;
  /** What the owner is told about where the conversation goes (doc 20 section 6.8); never a secret. */
  providerRetention: { provider: 'fake' | 'openai'; zdr: boolean; region: 'us' | 'eu' };
};

export function createAssistantRuntime(o: { config: Config; db: Db; clock: Clock; llm: LlmPort }): AssistantRuntime {
  const a = o.config.assistant;
  const gateway = createGateway(o.llm, { model: a.model, effort: a.effort, maxOutputTokens: a.maxOutputTokens, priceTable: a.priceTable,
    providerIdKeys: a.providerIdKeys, providerIdCurrentKeyId: a.providerIdCurrentKeyId });
  return {
    enabled: a.enabled,
    service: { ownerMessageMaxChars: a.ownerMessageMaxChars, turnsPerHour: a.turnsPerHour, turnDeadlineMs: a.turnDeadlineMs, watchdogGraceMs: a.watchdogGraceMs,
      setupFloorMicros: a.setupFloorMicros, model: a.model, providerProject: a.openai.projectId ?? 'fake', providerIdKeyId: a.providerIdCurrentKeyId ?? 'fake', providerIdKeyIds: Object.keys(a.providerIdKeys) },
    loop: { db: o.db, clock: o.clock, gateway,
      cfg: { enabled: a.enabled, platformDailyBudgetMicros: a.platformDailyBudgetMicros, maxLlmCalls: 8, cancelPollMs: 1000 },
      env: { clock: o.clock, platformMailDomain: o.config.platformMailDomain, linkAllowlist: o.config.broadcast.linkAllowlist,
        attachmentMaxBytes: o.config.limits.attachmentMaxBytes, reservedGroupWords: o.config.imports.groupReservedWords,
        // Owner-role read of the one commit predicate (the assistant role has no billing grant); a fresh read per call, so a mid-turn approval shows.
        commitGate: (tenantId) => o.db.withTenant(tenantId, (tx) => readCapacityGate(tx, { cfg: o.config.imports, billingEnabled: o.config.billing.enabled }, tenantId, { lock: false })) } },
    providerRetention: { provider: o.llm.provider, zdr: a.providerZdr, region: a.openai.baseUrl.includes('eu.') ? 'eu' : 'us' },
  };
}
