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
import type { DriveQuotaPort, OutboundMailPort, Ports } from './ports/types.ts';
import { hkdfSync } from 'node:crypto';
import type { WebhookHttpPort } from './ports/webhookHttp.ts';
import { createWebhookHttp } from './adapters/webhook-http/client.ts';
import type { KeyManagementPort } from './ports/kms.ts';
import type { OAuthClientPort } from './ports/oauth.ts';
import type { PaymentPort } from './ports/payment.ts';
import type { LlmPort } from './ports/llm.ts';
import { createOpenAiLlm } from './adapters/openai/llm.ts';
import { createFakeLlm } from './adapters/fakes/fakeLlm.ts';
import { createMailgunInbound } from './adapters/mailgun/inbound.ts';
import { createBrevoOutbound } from './adapters/brevo/outbound.ts';
import { createSesClient, createSesOutbound } from './adapters/ses/outbound.ts';
import { createGDrivePrivateShare } from './adapters/gdrive/privateShare.ts';
import { createGoogleOAuthClient } from './adapters/gdrive/oauthClient.ts';
import { createGDriveQuotaProbe } from './adapters/gdrive/quota.ts';
import { createZohoPublicLink } from './adapters/zoho/publicLink.ts';
import { createStructuralScanner } from './adapters/scan-structural/scanner.ts';
import type { FileScannerPort } from './ports/file-scanner.ts';
import { createFsBlobStore } from './adapters/blob-fs/blobStore.ts';
import { createS3BlobStore } from './adapters/blob-s3/blobStore.ts';
import { createFakeInbound } from './adapters/fakes/fakeInbound.ts';
import { createFakeOutbound } from './adapters/fakes/fakeOutbound.ts';
import { createFakePrivateShare } from './adapters/fakes/fakePrivateShare.ts';
import { createFakePublicLink } from './adapters/fakes/fakePublicLink.ts';
import { createFakeBlobStore } from './adapters/fakes/fakeBlob.ts';
import { createLocalKms } from './adapters/kms-local/keyWrap.ts';
import { createFakePayment } from './adapters/fakes/fakePayment.ts';
import { baseScenario, parseScenarioSpec, type ProviderScenario } from './adapters/fakes/scenarios.ts';

/**
 * The Drive connection tier's two seams (architecture §2.2), built from ADAPTERS ONLY — no
 * `domain/**` import here, which is what `test/arch/imports.test.ts`'s "no file imports both
 * adapters/** and domain|http/**" rule requires of every file, composition.ts included (that
 * test's own comment: "no file at all holds both halves"). `main.ts` is the caller that also
 * needs `domain/integrations/driveCredentials.ts`'s resolver — it imports BOTH this function's
 * *output* (plain port objects, not adapter code) and the domain module, which is fine: main.ts
 * itself never imports anything from `adapters/**` directly.
 */
export function buildDriveIntegrationPorts(config: Config): { kms: KeyManagementPort; driveOAuth: OAuthClientPort } {
  // A 32-byte zero key when unset (GOOGLE_CONNECT_ENABLED=false, so nothing ever wraps/unwraps
  // through it) keeps this constructor unconditional and cheap — see the call site's own comment.
  const kms = createLocalKms(config.driveConnect.tokenKek ?? Buffer.alloc(32).toString('base64'));
  const driveOAuth = createGoogleOAuthClient({
    clientId: config.google.clientId,
    clientSecret: config.google.clientSecret,
    redirectUri: config.driveConnect.redirectUri,
    authorizeUrl: config.driveConnect.oauth.authorizeUrl,
    tokenUrl: config.driveConnect.oauth.tokenUrl,
    revokeUrl: config.driveConnect.oauth.revokeUrl,
  });
  return { kms, driveOAuth };
}

export type BuildPortsOptions = {
  config: Config;
  clock: Clock;
  /** Tests pass a scenario directly; `PROVIDER_SCENARIO` is the env-driven equivalent. */
  scenario?: ProviderScenario;
  /** Reuse an already-built pair (`main.ts`'s two-step wiring) rather than constructing a fresh,
   *  functionally-identical one — omitted, `buildPorts` builds its own via the function above. */
  kms?: KeyManagementPort;
  driveOAuth?: OAuthClientPort;
  /**
   * ADV4 / architecture §2.1's credential resolver seam: a PLAIN FUNCTION VALUE (never an import
   * from `domain/**`, which this file may not touch) — `main.ts` builds it from
   * `domain/integrations/driveCredentials.ts`'s `createDriveTokenProvider` and hands it in.
   * Omitted (every deployment before this tier, and every test that does not exercise it), the
   * gdrive adapter keeps its pre-existing single-account static flow unchanged.
   */
  driveAccessTokenProvider?: (storageAccountId: string) => Promise<string>;
};

export type BuiltPorts = Ports & {
  /** FT-2: the structural upload scan for contact import (not one of the product-function providers). */
  fileScanner: FileScannerPort;
  kms: KeyManagementPort; driveOAuth: OAuthClientPort; driveQuota: DriveQuotaPort;
  /**
   * R20-4: every CONFIGURED outbound adapter, keyed by its delivery-webhook URL segment — the active
   * one plus any fallback whose credentials are present (`config.outbound.fallbackProviders`). The
   * delivery route dispatches on this; `outboundMail` stays the one adapter that SENDS. The fake
   * models Brevo's wire shape, so it registers as `brevo`.
   */
  outboundProviders: Readonly<Record<string, OutboundMailPort>>;
  /**
   * `payment` sits beside `kms`/`driveOAuth` rather than inside `Ports`, for the same reason: it is
   * selected by its own switch (`PAYMENT_PROVIDER`), not by the five product-function providers.
   */
  payment: PaymentPort;
  /** FT-2 Phase 4: the model. `fake` is scripted and refuses to boot on a live deployment with the assistant on (config.ts). */
  llm: LlmPort;
  /** Outgoing webhooks: the one client that may call an address an owner typed, and the key their signing secrets are sealed with. */
  webhookHttp: WebhookHttpPort;
  webhookKms: KeyManagementPort;
};

export function buildPorts(options: BuildPortsOptions): BuiltPorts {
  const { config, clock } = options;
  const { kms, driveOAuth } = options.kms && options.driveOAuth
    ? { kms: options.kms, driveOAuth: options.driveOAuth }
    : buildDriveIntegrationPorts(config);
  const scenario = options.scenario
    ?? (config.providers.scenario ? parseScenarioSpec(config.providers.scenario) : baseScenario('default'));

  const inboundMail = config.providers.inbound === 'mailgun'
    ? createMailgunInbound({
        signingKey: config.inbound.signingKey,
        authservId: config.inbound.authservId,
        maxSkewSeconds: config.inbound.maxSkewSeconds,
        apiKey: config.inbound.mailgunApiKey,
        apiBaseUrl: config.inbound.mailgunApiBaseUrl,
      })
    : createFakeInbound({
        // The fakes need a signing key so the payloads they build are really signed and really
        // verified. In a fake run the key is a fixed test constant, never a secret.
        signingKey: config.inbound.signingKey ?? 'fake-mailgun-signing-key',
        authservId: config.inbound.authservId,
        maxSkewSeconds: config.inbound.maxSkewSeconds,
        clock, scenario,
      });

  const makeBrevo = () => createBrevoOutbound({
    apiKey: config.outbound.brevoApiKey,
    webhookToken: config.outbound.brevoWebhookToken,
    maxAttachmentBytes: config.limits.attachmentMaxBytes,
    dailyBudget: scenario.outbound.dailyBudget,
  });
  // `sesRegion`/`sesConfigurationSet`/`sesSnsTopicArn`/`sesMaxSendRate` are required-when-live
  // (config.ts's `LIVE_CREDENTIALS.ses`), so the `!`s below are that guarantee made visible. The
  // RECEIVE-ONLY form (Brevo active, SES a fallback) has a region and topic but no keys and sends
  // nothing: `client: null` makes `send` fail with `AuthError` instead of reaching for ambient AWS
  // credentials.
  const makeSes = (opts: { sends: boolean }) => createSesOutbound({
    region: config.outbound.sesRegion!, configurationSet: config.outbound.sesConfigurationSet ?? '', snsTopicArn: config.outbound.sesSnsTopicArn!,
    maxSendRate: config.outbound.sesMaxSendRate ?? 1, dailyBudget: config.outbound.sesDailyQuota,
    maxAttachmentBytes: config.limits.attachmentMaxBytes, platformMailDomain: config.platformMailDomain,
    client: opts.sends && config.outbound.awsAccessKeyId && config.outbound.awsSecretAccessKey
      ? createSesClient({ region: config.outbound.sesRegion!, accessKeyId: config.outbound.awsAccessKeyId, secretAccessKey: config.outbound.awsSecretAccessKey })
      : null,
    nowMs: () => clock.epochMs(), sleep: (ms) => clock.sleep(ms),
  });

  const outboundMail: OutboundMailPort =
    config.providers.outbound === 'brevo' ? makeBrevo()
    : config.providers.outbound === 'ses' ? makeSes({ sends: true })
    : createFakeOutbound({
        // The fake verifies the delivery webhook's shared token for real, so it needs one — a
        // fixed test constant in a fake run, never a secret. Same shape as the inbound key above.
        clock, scenario, webhookToken: config.outbound.brevoWebhookToken ?? 'fake-brevo-webhook-token',
      });

  const outboundProviders: Record<string, OutboundMailPort> = {
    [config.providers.outbound === 'ses' ? 'ses' : 'brevo']: outboundMail,
  };
  for (const fallback of config.outbound.fallbackProviders) {
    outboundProviders[fallback] = fallback === 'brevo' ? makeBrevo() : makeSes({ sends: false });
  }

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
        ...(config.driveConnect.gdrive.baseUrl ? { baseUrl: config.driveConnect.gdrive.baseUrl } : {}),
        ...(config.driveConnect.gdrive.uploadUrl ? { uploadUrl: config.driveConnect.gdrive.uploadUrl } : {}),
        ...(options.driveAccessTokenProvider ? { getAccessToken: options.driveAccessTokenProvider } : {}),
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

  // R16-1: the read-only quota probe -- same Drive base URL (and test override) as the adapter above.
  const driveQuota = createGDriveQuotaProbe(
    config.driveConnect.gdrive.baseUrl ? { baseUrl: config.driveConnect.gdrive.baseUrl } : {});

  // §7.1: `upay` never reaches here — `config.ts` refuses to boot with it until the adapter exists
  // (UPAY's developer API is not public yet). Everything else gets the deterministic fake, which a
  // live deployment with billing enabled is also refused (`config.ts`'s billing cross-checks).
  const payment = createFakePayment();

  // FT-2: the model. `openai` needs the key, project and provider-id keys (config.ts's LIVE_CREDENTIALS.openai), so the `!`s
  // are that guarantee made visible. The adapter wraps the fetch in `guardFetch` itself; nothing here can bypass it.
  const llm: LlmPort = config.providers.llm === 'openai'
    ? createOpenAiLlm({
        apiKey: config.assistant.openai.apiKey!, baseURL: config.assistant.openai.baseUrl,
        projectId: config.assistant.openai.projectId, orgId: config.assistant.openai.orgId,
        timeoutMs: config.assistant.turnDeadlineMs,
      })
    : createFakeLlm();

  // A key of its own, derived, so an account without Drive has one too. Changing SESSION_SECRET makes the
  // sealed signing secrets unreadable: those webhooks then say so and the owner makes a new secret. Nothing is ever sent unsigned.
  const webhookKms = createLocalKms(Buffer.from(hkdfSync('sha256', config.sessionSecret, '', 'swenlly webhook secrets v1', 32)).toString('base64'));

  return { webhookHttp: createWebhookHttp(), webhookKms, inboundMail, outboundMail, privateShare, publicLink, blobStore, kms, driveOAuth, driveQuota, outboundProviders, payment, llm, fileScanner: createStructuralScanner() };
}
