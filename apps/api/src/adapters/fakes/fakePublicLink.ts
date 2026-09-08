/**
 * apps/api/src/adapters/fakes/fakePublicLink.ts — the deterministic Zoho-WorkDrive-class provider.
 *
 * `zohoRequiresJsonApiAccept` is modelled at the ADAPTER contract level rather than here: the
 * 415-unless-`Accept: application/vnd.api+json` quirk (`research/05 §2`) is a property of the
 * HTTP adapter, and the contract test asserts the real adapter sends that header. What the fake
 * owns is the domain-visible behaviour: an upload produces a ref, a link can be created once and
 * revoked, and a revoked link stops resolving.
 */
import type { BlobRef, ExternalRef, PublicLinkPort, StorageAccountRef } from '../../ports/types.ts';
import { NotFoundError, TransientError } from '../../lib/errors.ts';
import { baseScenario, rngId, seededRng, type ProviderScenario, type Rng } from './scenarios.ts';

export type FakePublicLink = PublicLinkPort & {
  links: Map<string, { linkId: string; url: string; externalId: string; state: 'active' | 'revoked' }>;
  objects: Map<string, { externalId: string; name: string; storageAccountId: string }>;
};

export function createFakePublicLink(options: { scenario?: ProviderScenario; seed?: string } = {}): FakePublicLink {
  const scenario = options.scenario ?? baseScenario('fake');
  const rng: Rng = seededRng(options.seed ?? `${scenario.name}:publicLink`);
  const objects = new Map<string, { externalId: string; name: string; storageAccountId: string }>();
  const links = new Map<string, { linkId: string; url: string; externalId: string; state: 'active' | 'revoked' }>();
  let outageBudget = scenario.publicLink.outageCalls;

  const outage = () => {
    if (outageBudget > 0) { outageBudget--; throw new TransientError('fake-zoho', 'simulated outage'); }
  };

  return {
    provider: 'fake-zoho',
    objects,
    links,

    async upload(input: { blob: BlobRef; name: string; folder: string; account: StorageAccountRef }) {
      outage();
      const externalId = rngId(rng, 'zoho');
      objects.set(externalId, { externalId, name: input.name, storageAccountId: input.account.id });
      return { storageAccountId: input.account.id, externalId };
    },

    async createPublicLink(ref: ExternalRef, _opts: { allowDownload: boolean }) {
      outage();
      if (!objects.has(ref.externalId)) throw new NotFoundError('fake-zoho', 'file');
      const linkId = rngId(rng, 'link');
      const url = `https://workdrive.fake/external/${linkId}`;
      links.set(linkId, { linkId, url, externalId: ref.externalId, state: 'active' });
      return { linkId, url };
    },

    async revokeLink(linkId: string) {
      outage();
      const link = links.get(linkId);
      if (!link) throw new NotFoundError('fake-zoho', 'link');
      link.state = 'revoked';
    },
  };
}
