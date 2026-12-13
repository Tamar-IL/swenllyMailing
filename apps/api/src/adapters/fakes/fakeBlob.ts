/**
 * apps/api/src/adapters/fakes/fakeBlob.ts — the in-memory canonical blob store.
 *
 * Architecture §3.1: the blob store exists so Google and Zoho are *delivery channels, not the
 * system of record*. The key is content-addressed (`sha256/<digest>`) so a re-upload of the same
 * bytes is free and idempotent, which is also what makes `files.sha256` and `files.blob_key`
 * consistent by construction rather than by convention.
 */
import { createHash } from 'node:crypto';
import type { BlobRef, BlobStorePort } from '../../ports/types.ts';
import { NotFoundError, PermanentError, TransientError } from '../../lib/errors.ts';
import { baseScenario, type ProviderScenario } from './scenarios.ts';

export type FakeBlobStore = BlobStorePort & { store: Map<string, Buffer> };

export function createFakeBlobStore(options: { scenario?: ProviderScenario } = {}): FakeBlobStore {
  const scenario = options.scenario ?? baseScenario('fake');
  const store = new Map<string, Buffer>();
  let outageBudget = scenario.blob.outageCalls;

  const outage = () => {
    if (outageBudget > 0) { outageBudget--; throw new TransientError('fake-blob', 'simulated outage'); }
  };

  const mustGet = (ref: { key: string }): Buffer => {
    const b = store.get(ref.key);
    if (!b) throw new NotFoundError('fake-blob', 'blob');
    return b;
  };

  return {
    provider: 'memory',
    store,

    async put(bytes: Buffer, meta?: { sha256?: string; scope?: string }) {
      outage();
      const sha256 = createHash('sha256').update(bytes).digest('hex');
      if (meta?.sha256 && meta.sha256 !== sha256) {
        throw new PermanentError('fake-blob', 'sha256 mismatch: the bytes are not what the caller claimed');
      }
      if (meta?.scope !== undefined && !/^[0-9a-f-]{36}\/[0-9a-f-]{36}$/.test(meta.scope)) throw new PermanentError('fake-blob', 'invalid blob scope');
      const key = meta?.scope ? `scoped/${meta.scope}/${sha256}` : `sha256/${sha256}`;
      store.set(key, Buffer.from(bytes));
      return { key, sizeBytes: bytes.length, sha256 };
    },

    async get(ref: BlobRef | { key: string }) { outage(); return Buffer.from(mustGet(ref)); },
    async size(ref: BlobRef | { key: string }) { outage(); return mustGet(ref).length; },
    async delete(ref: BlobRef | { key: string }) { outage(); store.delete(ref.key); },
  };
}
