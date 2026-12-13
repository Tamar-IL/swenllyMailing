/**
 * apps/api/src/adapters/blob-fs/blobStore.ts — the filesystem blob store (dev and staging).
 *
 * Content-addressed: the key is `sha256/<digest>`, so writing the same bytes twice is idempotent
 * and `files.sha256` / `files.blob_key` cannot disagree. Writes go to a temp file and are
 * renamed into place, so a crash mid-write leaves no half-blob under a valid key.
 */
import { createHash, randomBytes } from 'node:crypto';
import { mkdir, readFile, rename, rm, stat, writeFile } from 'node:fs/promises';
import { dirname, join, resolve } from 'node:path';
import type { BlobRef, BlobStorePort } from '../../ports/types.ts';
import { NotFoundError, PermanentError, TransientError } from '../../lib/errors.ts';

const SCOPE = /^[0-9a-f-]{36}\/[0-9a-f-]{36}$/;

export function createFsBlobStore(root: string): BlobStorePort {
  const base = resolve(root);

  const pathFor = (key: string): string => {
    // The key is ours, but it still reaches the filesystem — treat it as untrusted.
    if (!/^(sha256\/[0-9a-f]{64}|scoped\/[0-9a-f-]{36}\/[0-9a-f-]{36}\/[0-9a-f]{64})$/.test(key)) throw new PermanentError('fs', `refusing an unrecognised blob key: ${key}`);
    return join(base, key);
  };

  return {
    provider: 'fs',

    async put(bytes: Buffer, meta?: { sha256?: string; scope?: string }) {
      const sha256 = createHash('sha256').update(bytes).digest('hex');
      if (meta?.sha256 && meta.sha256 !== sha256) {
        throw new PermanentError('fs', 'sha256 mismatch: the bytes are not what the caller claimed');
      }
      if (meta?.scope !== undefined && !SCOPE.test(meta.scope)) throw new PermanentError('fs', 'invalid blob scope');
      const key = meta?.scope ? `scoped/${meta.scope}/${sha256}` : `sha256/${sha256}`;
      const target = pathFor(key);
      await mkdir(dirname(target), { recursive: true });
      const tmp = `${target}.${randomBytes(6).toString('hex')}.tmp`;
      try {
        await writeFile(tmp, bytes);
        await rename(tmp, target);
      } catch (cause) {
        await rm(tmp, { force: true }).catch(() => {});
        throw new TransientError('fs', `blob write failed: ${String(cause)}`);
      }
      return { key, sizeBytes: bytes.length, sha256 };
    },

    async get(ref: BlobRef | { key: string }) {
      try { return await readFile(pathFor(ref.key)); }
      catch { throw new NotFoundError('fs', 'blob'); }
    },

    async size(ref: BlobRef | { key: string }) {
      try { return (await stat(pathFor(ref.key))).size; }
      catch { throw new NotFoundError('fs', 'blob'); }
    },

    async delete(ref: BlobRef | { key: string }) { await rm(pathFor(ref.key), { force: true }); },
  };
}
