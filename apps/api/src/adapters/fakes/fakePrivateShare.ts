/**
 * apps/api/src/adapters/fakes/fakePrivateShare.ts — the deterministic Drive-class provider.
 *
 * The important behaviour is `shareCap(n)`: `addViewer` succeeds n times PER EXTERNAL REF and
 * then throws `ShareQuotaExceededError` **forever for that ref** — exactly like a per-file
 * quota, so the Sharing Engine's rotation is genuinely exercised rather than mocked away
 * (architecture §4.3). `shareCapSilent(n)` models the open question in `research/06 §6`:
 * a provider that accepts past the cap but records a grant that does not work.
 *
 * `calls` and `maxConcurrent` are the assertion surface the AC-F6 concurrency test needs
 * ("the lock actually serialized": exactly one `copy` call, max concurrency 1).
 */
import type { BlobRef, ExternalRef, PrivateSharePort, StorageAccountRef } from '../../ports/types.ts';
import { NotFoundError, ShareQuotaExceededError, TransientError } from '../../lib/errors.ts';
import { baseScenario, rngId, seededRng, type ProviderScenario, type Rng } from './scenarios.ts';
import type { Clock } from '../../lib/clock.ts';

type FakeObject = {
  externalId: string;
  storageAccountId: string;
  name: string;
  /** Grants that actually work. A `shareCapSilent` grant past the cap is NOT in here. */
  viewers: Map<string, { permissionId: string; functional: boolean }>;
  grantCount: number;
};

export type FakePrivateShare = PrivateSharePort & {
  objects: Map<string, FakeObject>;
  calls: (method: string) => number;
  maxConcurrent: (method: string) => number;
  /** Does this address have a grant that actually works on this ref? (`shareCapSilent` probe.) */
  hasFunctionalGrant: (ref: ExternalRef, email: string) => boolean;
};

export function createFakePrivateShare(options: {
  clock: Clock; scenario?: ProviderScenario; seed?: string;
}): FakePrivateShare {
  const scenario = options.scenario ?? baseScenario('fake');
  const cfg = scenario.privateShare;
  const rng: Rng = seededRng(options.seed ?? `${scenario.name}:privateShare`);

  const objects = new Map<string, FakeObject>();
  const callCounts = new Map<string, number>();
  const inFlight = new Map<string, number>();
  const peak = new Map<string, number>();
  let outageBudget = cfg.outageCalls;
  let copyFailuresLeft = cfg.copyFailsOnce ? 1 : 0;

  const enter = (method: string) => {
    callCounts.set(method, (callCounts.get(method) ?? 0) + 1);
    const n = (inFlight.get(method) ?? 0) + 1;
    inFlight.set(method, n);
    peak.set(method, Math.max(peak.get(method) ?? 0, n));
  };
  const leave = (method: string) => inFlight.set(method, (inFlight.get(method) ?? 1) - 1);

  const outage = () => {
    if (outageBudget > 0) { outageBudget--; throw new TransientError('fake-gdrive', 'simulated outage'); }
  };

  const mustGet = (ref: ExternalRef): FakeObject => {
    const o = objects.get(ref.externalId);
    if (!o) throw new NotFoundError('fake-gdrive', 'file');
    return o;
  };

  return {
    provider: 'fake-gdrive',
    objects,
    calls: (method) => callCounts.get(method) ?? 0,
    maxConcurrent: (method) => peak.get(method) ?? 0,
    hasFunctionalGrant: (ref, email) => objects.get(ref.externalId)?.viewers.get(email.toLowerCase())?.functional === true,

    async upload(input: { blob: BlobRef; name: string; folder: string; account: StorageAccountRef }) {
      enter('upload');
      try {
        outage();
        const externalId = rngId(rng, 'drive');
        objects.set(externalId, {
          externalId, storageAccountId: input.account.id, name: input.name,
          viewers: new Map(), grantCount: 0,
        });
        return { storageAccountId: input.account.id, externalId };
      } finally { leave('upload'); }
    },

    async copy(ref: ExternalRef, name: string) {
      enter('copy');
      try {
        outage();
        const source = mustGet(ref);
        if (copyFailuresLeft > 0) { copyFailuresLeft--; throw new TransientError('fake-gdrive', 'simulated copy failure'); }
        if (cfg.copyLatencyMs > 0) await options.clock.sleep(cfg.copyLatencyMs);
        const externalId = rngId(rng, 'drive');
        objects.set(externalId, {
          externalId, storageAccountId: source.storageAccountId, name,
          viewers: new Map(), grantCount: 0,
        });
        return { storageAccountId: source.storageAccountId, externalId };
      } finally { leave('copy'); }
    },

    async addViewer(ref: ExternalRef, email: string) {
      enter('addViewer');
      try {
        outage();
        const o = mustGet(ref);
        const key = email.toLowerCase();
        const existing = o.viewers.get(key);
        if (existing) return { permissionId: existing.permissionId, openUrl: `https://drive.fake/${o.externalId}` };

        const atCap = o.grantCount >= cfg.shareCap;
        if (atCap && !cfg.silentPastCap) {
          // Per-REF and permanent, exactly like a per-file quota.
          throw new ShareQuotaExceededError('fake-gdrive', { externalId: o.externalId, grants: o.grantCount });
        }
        const permissionId = rngId(rng, 'perm');
        o.viewers.set(key, { permissionId, functional: !atCap });
        o.grantCount++;
        return { permissionId, openUrl: `https://drive.fake/${o.externalId}` };
      } finally { leave('addViewer'); }
    },

    async revokeViewer(ref: ExternalRef, permissionId: string) {
      enter('revokeViewer');
      try {
        outage();
        const o = mustGet(ref);
        for (const [email, v] of o.viewers) if (v.permissionId === permissionId) o.viewers.delete(email);
      } finally { leave('revokeViewer'); }
    },

    async delete(ref: ExternalRef) {
      enter('delete');
      try { outage(); objects.delete(ref.externalId); } finally { leave('delete'); }
    },
  };
}
