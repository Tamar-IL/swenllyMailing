/** apps/api/src/jobs/handlers/processInbound.ts — runs the §2 inbound pipeline for one message. */
import type { JobHandler } from '../worker.ts';
import type { JobRecord } from '../queue.ts';
import { processInbound, type PipelineDeps } from '../../domain/inbound/pipeline.ts';

export function processInboundHandler(deps: PipelineDeps): JobHandler {
  return async (job: JobRecord) => {
    const id = job.payload['inboundMessageId'];
    if (typeof id !== 'string') throw new Error('process_inbound: payload.inboundMessageId is required');
    await processInbound(deps, id);
  };
}
