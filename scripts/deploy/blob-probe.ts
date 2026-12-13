/**
 * scripts/deploy/blob-probe.ts — first-boot proof that PROVIDER_BLOB=s3 really works against the
 * configured Object Storage endpoint, using the SAME adapter the app uses (apps/api/src/adapters/
 * blob-s3) and the SAME config the app boots from (loadConfig(): all production interlocks apply).
 *
 * Why this exists: docs/design/16-deploy.md §2 records that the S3 adapter has only ever been
 * exercised against a fake S3 server. The deployment's endpoint style (path-style vs virtual-
 * hosted), region string and credentials are therefore unverified until a real PUT/GET/DELETE
 * round-trips, and the cheapest place to find out is first boot, not the first customer upload.
 *
 * It writes one random, content-addressed object, reads it back, compares bytes, deletes it.
 * Exit 0 = the endpoint, region, bucket, keys and BLOB_S3_FORCE_PATH_STYLE are all consistent.
 * It reaches no other provider and touches no database.
 *
 *   docker compose ... run --rm --no-deps web node_modules/.bin/tsx scripts/deploy/blob-probe.ts
 */
import { randomBytes } from 'node:crypto';
import { loadConfig } from '../../apps/api/src/config.ts';
import { createS3BlobStore } from '../../apps/api/src/adapters/blob-s3/blobStore.ts';
import { systemClock } from '../../apps/api/src/lib/clock.ts';

async function main(): Promise<void> {
  const config = loadConfig();
  if (config.providers.blob !== 's3') {
    throw new Error(`PROVIDER_BLOB is '${config.providers.blob}', not 's3': nothing to probe`);
  }
  const b = config.blobS3;
  const store = createS3BlobStore({
    endpoint: b.endpoint!, region: b.region!, bucket: b.bucket!,
    accessKeyId: b.accessKeyId!, secretAccessKey: b.secretAccessKey!,
    forcePathStyle: b.forcePathStyle, clock: systemClock,
  });
  const payload = Buffer.concat([Buffer.from('swenlly-blob-probe:'), randomBytes(32)]);
  const where = `${b.endpoint} bucket ${b.bucket} (${b.forcePathStyle ? 'path-style' : 'virtual-hosted'}, region ${b.region})`;

  const ref = await store.put(payload);
  try {
    const back = await store.get(ref);
    if (!back.equals(payload)) throw new Error('GET returned different bytes than PUT wrote');
    const size = await store.size(ref);
    if (size !== payload.length) throw new Error(`HEAD size ${size} != ${payload.length}`);
  } finally {
    await store.delete(ref);
  }
  process.stdout.write(`blob-probe: PUT/GET/HEAD/DELETE round-trip OK against ${where}\n`);
}

main().catch((err: unknown) => {
  const msg = err instanceof Error ? err.message : String(err);
  process.stderr.write(
    `blob-probe: FAILED: ${msg}\n`
    + '  Check BLOB_S3_ENDPOINT / BLOB_S3_REGION / BLOB_S3_BUCKET / keys, and try flipping\n'
    + '  BLOB_S3_FORCE_PATH_STYLE (deploy/hetzner/README.md, "Object Storage").\n');
  process.exit(1);
});
