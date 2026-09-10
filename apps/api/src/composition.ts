/**
 * apps/api/src/composition.ts — the ONLY file that decides fake versus real (architecture §2, §7).
 *
 * `domain/**` may not import `adapters/**`. This file is the seam where the two meet, and
 * `test/arch/imports.test.ts` fails the build if any other file crosses it. That is what keeps
 * the port layer honest: a domain module that reaches for a Mailgun field name cannot compile
 * past review.
 *
 * The five provider switches are INDEPENDENT (§7.2), so a live Mailgun run can still use a fake
 * Drive. `NODE_ENV=test` cannot select a live provider at all — `config.ts` refuses to build.
 */
import type { Config } from './config.ts';
import type { Clock } from './lib/clock.ts';
import type { Ports } from './ports/types.ts';
import { createMailgunInbound } from './adapters/mailgun/inbound.ts';
import { createBrevoOutbound } from './adapters/brevo/outbound.ts';
import { createGDrivePrivateShare } from './adapters/gdrive/privateShare.ts';
import { createZohoPublicLink } from './adapters/zoho/publicLink.ts';
import { createFsBlobStore } from './adapters/blob-fs/blobStore.ts';
import { createS3BlobStore } from './adapters/blob-s3/blobStore.ts';
import { createFakeInbound } from './adapters/fakes/fakeInbound.ts';
import { createFakeOutbound } from './adapters/fakes/fakeOutbound.ts';
import { createFakePrivateShare } from './adapters/fakes/fakePrivateShare.ts';
import { createFakePublicLink } from './adapters/fakes/fakePublicLink.ts';
import { createFakeBlobStore } from './adapters/fakes/fakeBlob.ts';
import { baseScenario, parseScenarioSpec, type ProviderScenario } from './adapters/fakes/scenarios.ts';

export type BuildPortsOptions = {
  config: Config;
  clock: Clock;
  /** Tests pass a scenario directly; `PROVIDER_SCENARIO` is the env-driven equivalent. */
  scenario?: ProviderScenario;
};

export function buildPorts(options: BuildPortsOptions): Ports {
  const { config, clock } = options;
  const scenario = options.scenario
    ?? (config.providers.scenario ? parseScenarioSpec(config.providers.scenario) : baseScenario('default'));

  const inboundMail = config.providers.inbound === 'mailgun'
    ? createMailgunInbound({
        signingKey: config.inbound.signingKey,
        authservId: config.inbound.authservId,
        maxSkewSeconds: config.inbound.maxSkewSeconds,
        apiKey: null,
      })
    : createFakeInbound({
        // The fakes need a signing key so the payloads they build are really signed and really
        // verified. In a fake run the key is a fixed test constant, never a secret.
        signingKey: config.inbound.signingKey ?? 'fake-mailgun-signing-key',
        authservId: config.inbound.authservId,
        maxSkewSeconds: config.inbound.maxSkewSeconds,
        clock, scenario,
      });

  const outboundMail = config.providers.outbound === 'brevo'
    ? createBrevoOutbound({
        apiKey: config.outbound.brevoApiKey,
        webhookToken: config.outbound.brevoWebhookToken,
        maxAttachmentBytes: config.limits.attachmentMaxBytes,
        dailyBudget: scenario.outbound.dailyBudget,
      })
    : createFakeOutbound({
        // The fake verifies the delivery webhook's shared token for real, so it needs one — a
        // fixed test constant in a fake run, never a secret. Same shape as the inbound key above.
        clock, scenario, webhookToken: config.outbound.brevoWebhookToken ?? 'fake-brevo-webhook-token',
      });

  // S-2 (critic, `docs/review/25-critic.md`): S3 is the production choice (architecture §3.1) —
  // `config.ts`'s `LIVE_CREDENTIALS.s3` already refuses to boot without every BLOB_S3_* var
  // present, so by the time this line runs they are guaranteed non-null; the `!` below is that
  // guarantee made visible rather than a silent assumption.
  const blobStore =
    config.providers.blob === 'fs' ? createFsBlobStore(config.blobFsRoot)
    : config.providers.blob === 'memory' ? createFakeBlobStore({ scenario })
    : createS3BlobStore({
        endpoint: config.blobS3.endpoint!, region: config.blobS3.region!, bucket: config.blobS3.bucket!,
        accessKeyId: config.blobS3.accessKeyId!, secretAccessKey: config.blobS3.secretAccessKey!,
        forcePathStyle: config.blobS3.forcePathStyle,
        clock,
      });

  // The storage ports take a BlobRef — a handle — and resolve it themselves. Wiring the reader
  // here rather than passing buffers down keeps a large file out of every intermediate frame,
  // and keeps `domain/**` from ever holding provider bytes. Built AFTER the blob store for that
  // reason, which is why this block moved below it.
  const readBlob = (ref: { key: string }) => blobStore.get(ref);

  const privateShare = config.providers.privateShare === 'gdrive'
    ? createGDrivePrivateShare({
        clientId: config.google.clientId,
        clientSecret: config.google.clientSecret,
        refreshToken: config.google.refreshToken,
        readBlob,
      })
    : createFakePrivateShare({ clock, scenario });

  const publicLink = config.providers.publicLink === 'zoho'
    ? createZohoPublicLink({
        clientId: config.zoho.clientId,
        clientSecret: config.zoho.clientSecret,
        refreshToken: config.zoho.refreshToken,
        teamFolderId: config.zoho.teamFolderId,
        readBlob,
      })
    : createFakePublicLink({ scenario });

  return { inboundMail, outboundMail, privateShare, publicLink, blobStore };
}
