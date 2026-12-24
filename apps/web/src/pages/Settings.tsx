/**
 * apps/web/src/pages/Settings.tsx — UX §2.9.
 *
 * Two of the five sections are about what this screen deliberately does NOT do, and in both cases
 * the reason is printed next to the control rather than implied by its absence (visual §4.1:
 * "never a bare disabled button — the reason must be visible in text next to it").
 *
 *   **Consent mode (D8).** §2.9B designs a self-serve radio group. Decision D8 overrules it for
 *   the MVP: a one-click path to the largest liability in the product does not need to exist in
 *   month one. AC-S6 asks that the mode be "recorded per customer and shown in the dashboard",
 *   which it is — here, on Home and on Subscribers. The switch is support-assisted, and the
 *   ₪1,000 sentence explains why. The database enforces the same thing underneath
 *   (`tenants_guard_consent_mode` raises `42501` for the app role), so this is a stated policy,
 *   not a hidden button.
 *
 *   **Daily digest (D9).** Built: a plain on/off toggle plus a local send hour, same pattern as
 *   the commercial-label checkbox above. No reply-based "stop" keyword — see
 *   `domain/mail/templates.ts`'s `owner_digest` comment on the backend for why (it would need
 *   `domain/inbound/classify.ts`, out of this change's scope); this toggle is the real off switch.
 *
 * The reply-to address is editable but gated: a code is mailed TO THE PROPOSED ADDRESS and only a
 * correct code moves `tenants.owner_email`. A typo can fail to verify; it cannot silently point
 * every recipient reply at a stranger.
 */
import { useEffect, useState } from 'react';
import { useSearchParams } from 'react-router-dom';
import { Machine } from '../lib/bidi.tsx';
import {
  Button, Checkbox, CodeField, CopyButton, EmailField, ErrorState, Loading, Modal, TextArea,
  TextField,
} from '../components/primitives.tsx';
import { InfoStrip, ScreenHeader, Section } from '../components/status.tsx';
import {
  DriveBlockedNotice, DriveConnectedCard, DriveDisconnectDialogBody, DriveNotConnectedCard,
  DriveOAuthReturnNotice, DriveReconnectCard, DriveStatusTag, DriveSwapDialogBody,
  describeDriveConnectError, describeDriveDisconnectError, parseDriveConnectOutcome,
} from '../components/drive.tsx';
import * as he from '../i18n/he.ts';
import { api, ApiError, type DriveConnectResponse, type DriveConnection, type SettingsView } from '../lib/api.ts';
import { useQuery, useToast } from '../lib/hooks.tsx';
import { BrandSection } from '../components/pictures/BrandSection.tsx';
import { PreferencesSection } from '../components/preferences/PreferencesSection.tsx';
import { IntegrationsSettingsSection } from '../components/integrations/shared.tsx';
import { AssistantSettingsSection } from '../components/assistantSettings.tsx';

const WELCOME_TEXT_MAX = 400;

/** §2.9C — read-only, so the owner knows what we recognise. Mirrors `lib/hebrew.ts`'s closed set. */
const UNSUBSCRIBE_WORDS = ['הסר', 'הסרה', 'להסיר', 'הסירו', 'ביטול', 'unsubscribe', 'stop'];

export function SettingsScreen() {
  const toast = useToast();
  const view = useQuery<SettingsView>('/api/settings');

  const [displayName, setDisplayName] = useState('');
  const [identityLine, setIdentityLine] = useState('');
  const [commercialLabel, setCommercialLabel] = useState(true);
  const [unsubscribeIntro, setUnsubscribeIntro] = useState('');
  const [welcomeText, setWelcomeText] = useState('');
  const [digestEnabled, setDigestEnabled] = useState(true);
  const [digestHourLocal, setDigestHourLocal] = useState(8);
  const [errors, setErrors] = useState<string[]>([]);
  const [busy, setBusy] = useState(false);

  const [replyTo, setReplyTo] = useState('');
  const [code, setCode] = useState('');
  const [replyToError, setReplyToError] = useState<string | null>(null);
  const [replyBusy, setReplyBusy] = useState(false);

  // -----------------------------------------------------------------------------------------
  // Section F — the customer-connected Google Drive tier (docs/design/18-drive-connection-ux.md,
  // docs/design/17-drive-connection-architecture.md). See components/drive.tsx's own header for
  // the contract this is built against and the one flagged gap (the `drive` return-outcome query
  // parameter).
  // -----------------------------------------------------------------------------------------
  const drive = useQuery<DriveConnection>('/api/integrations/drive');
  const [searchParams, setSearchParams] = useSearchParams();
  // Read once, on mount: the outcome is consumed and the param stripped so a reload of /settings
  // does not replay a one-time OAuth-return banner as if it just happened again.
  const [driveOutcome] = useState(() => parseDriveConnectOutcome(searchParams));
  const [driveConnectBusy, setDriveConnectBusy] = useState(false);
  const [driveBlocked, setDriveBlocked] = useState(false);
  const [driveDialog, setDriveDialog] = useState<'disconnect' | 'final' | 'swap' | null>(null);
  const [driveDialogBusy, setDriveDialogBusy] = useState(false);

  useEffect(() => {
    if (driveOutcome === null) return;
    // §2.3's master-list row names this state ("OAuth return — success toast/banner") but the UX
    // doc drafts no exact sentence for it (unlike every denial/error state, which is verbatim) —
    // a tasteful default, filled in and flagged here per CLAUDE.md §2's "state assumptions" rule.
    if (driveOutcome === 'connected') toast(he.drive.connectedSuccess);
    const next = new URLSearchParams(searchParams);
    next.delete('drive');
    setSearchParams(next, { replace: true });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const startDriveConnect = async () => {
    setDriveConnectBusy(true);
    setDriveBlocked(false);
    try {
      const res = await api<DriveConnectResponse>('/api/integrations/drive/connect', { method: 'POST' });
      // Full-page redirect (architecture §1.2/§2 note 5) — never a popup, so §6.3's failure mode
      // is only the residual "the navigation itself did not happen" case, caught below.
      window.location.assign(res.authorizeUrl);
    } catch (err) {
      if (err instanceof ApiError && err.isOffline) toast(describeDriveConnectError(err));
      else setDriveBlocked(true);
    } finally {
      setDriveConnectBusy(false);
    }
  };

  const confirmDriveDialog = async () => {
    if (driveDialog === 'swap') { setDriveDialog(null); await startDriveConnect(); return; }
    setDriveDialogBusy(true);
    try {
      await api('/api/integrations/drive/disconnect', { method: 'POST' });
      toast(he.drive.disconnected);
      setDriveDialog(null);
      drive.refetch();
    } catch (err) {
      toast(describeDriveDisconnectError(err));
    } finally {
      setDriveDialogBusy(false);
    }
  };

  useEffect(() => {
    if (!view.data) return;
    setDisplayName(view.data.tenant.displayName);
    setIdentityLine(view.data.settings.senderIdentityLine);
    setCommercialLabel(view.data.settings.commercialLabel);
    setUnsubscribeIntro(view.data.settings.unsubscribeIntro);
    setWelcomeText(view.data.settings.welcomeText ?? '');
    setDigestEnabled(view.data.settings.digestEnabled);
    setDigestHourLocal(view.data.settings.digestHourLocal);
  }, [view.data]);

  if (view.loading && !view.data) return <Loading label={he.shell.loading} />;
  if (view.error) {
    return <ErrorState title={he.errors.loadFailed} onRetry={view.refetch} retryLabel={he.errors.retry} />;
  }
  if (!view.data) return null;
  const data = view.data;

  const save = async () => {
    setBusy(true); setErrors([]);
    try {
      await api('/api/settings', {
        method: 'PATCH',
        body: {
          displayName, senderIdentityLine: identityLine, commercialLabel,
          unsubscribeIntro, welcomeText: welcomeText.trim() === '' ? null : welcomeText,
          digestEnabled, digestHourLocal,
        },
      });
      toast(he.settings.saved);
      view.refetch();
    } catch (err) {
      // The server's field errors are shown as-is: they are the only thing that tells the owner
      // WHICH field to fix (e.g. A9's "must not contain a link").
      const detail = err instanceof ApiError ? err.detail['errors'] : null;
      setErrors(Array.isArray(detail) ? detail as string[] : [he.errors.saveFailed]);
    } finally { setBusy(false); }
  };

  const requestReplyTo = async () => {
    setReplyBusy(true); setReplyToError(null);
    try {
      await api('/api/settings/reply-to/request', { method: 'POST', body: { email: replyTo } });
      view.refetch();
    } catch { setReplyToError(he.errors.saveFailed); } finally { setReplyBusy(false); }
  };

  const confirmReplyTo = async () => {
    setReplyBusy(true); setReplyToError(null);
    try {
      await api('/api/settings/reply-to/confirm', { method: 'POST', body: { code } });
      toast(he.settings.replyToChanged);
      setCode(''); setReplyTo('');
      view.refetch();
    } catch { setReplyToError(he.settings.replyToBadCode); } finally { setReplyBusy(false); }
  };

  const footerPreview = [
    '--',
    identityLine || '…',
    unsubscribeIntro,
    data.unsubscribeCore.replace('{unsubscribeAddress}',
      `cust-${data.tenant.slug}+unsub-<אישי לכל נמען>@…`),
  ].filter(Boolean).join('\n');

  return (
    <>
      <ScreenHeader title={he.settings.title} />

      {errors.length > 0 ? (
        <div className="error-state" role="alert">
          <ul className="plain-list">{errors.map((e) => <li key={e}>{e}</li>)}</ul>
        </div>
      ) : null}

      {/* A — sender identity (AC-B2, AC-B3, AC-B6) */}
      <Section title={he.settings.sections.sender}>
        <TextField
          label={he.settings.displayName} value={displayName}
          help={he.interpolate(he.settings.displayNamePreview, { name: displayName || '…' }).join('')}
          onChange={(e) => setDisplayName(e.currentTarget.value)}
        />

        <div className="setting-row">
          <div>
            <p className="field__label">{he.settings.replyTo}</p>
            <Machine value={data.tenant.ownerEmail} />
            <p className="field__help">{he.settings.replyToHelp}</p>
          </div>
        </div>

        {data.pendingReplyTo ? (
          <div className="setting-pending">
            <p>
              {he.interpolate(he.settings.replyToCodeSent, {
                email: <Machine key="e" value={data.pendingReplyTo.proposed} />,
              }).map((part, i) => <span key={i}>{part as React.ReactNode}</span>)}
            </p>
            <CodeField
              label={he.settings.replyToCodeLabel} value={code} error={replyToError}
              onChange={(e) => setCode(e.currentTarget.value)}
            />
            <Button variant="primary" size="sm" loading={replyBusy} onClick={() => void confirmReplyTo()}>
              {he.settings.replyToConfirm}
            </Button>
          </div>
        ) : (
          <div className="setting-pending">
            <EmailField
              label={he.settings.replyToChange} value={replyTo} error={replyToError}
              onChange={(e) => setReplyTo(e.currentTarget.value)}
            />
            <Button variant="secondary" size="sm" loading={replyBusy} onClick={() => void requestReplyTo()}>
              {he.settings.replyToChange}
            </Button>
          </div>
        )}

        <TextField
          label={he.settings.identityLine}
          help={<>{he.settings.identityLineHelp} <strong>{he.settings.identityLineRequired}</strong></>}
          value={identityLine}
          onChange={(e) => setIdentityLine(e.currentTarget.value)}
        />

        <Checkbox
          label={<>{he.settings.commercialLabel} — {he.settings.commercialLabelHelp}</>}
          checked={commercialLabel} onChange={setCommercialLabel}
        />
        <p className="field__help">{he.settings.commercialLabelNote}</p>

        <TextArea
          label={he.settings.welcomeText}
          help={he.interpolate(he.settings.welcomeTextHelp, { n: WELCOME_TEXT_MAX }).join('')}
          rows={4} maxLength={WELCOME_TEXT_MAX} value={welcomeText}
          onChange={(e) => setWelcomeText(e.currentTarget.value)}
        />
      </Section>

      {/* B — consent mode (AC-S6, D8). Displayed and recorded; changed through support. */}
      <BrandSection businessName={displayName} />

      <PreferencesSection />

      <Section title={he.settings.sections.consent}>
        <p className="setting-current">
          {he.interpolate(he.settings.consentCurrent, {
            mode: data.tenant.consentMode === 'double_opt_in'
              ? `${he.consentMode.double} ${he.consentMode.recommended}`
              : he.consentMode.single,
          }).join('')}
        </p>
        <p className="field__help">
          {data.tenant.consentMode === 'double_opt_in'
            ? he.settings.consentDouble : he.settings.consentSingle}
        </p>
        {/* The reason, next to the absent control. */}
        <InfoStrip tone="warn">{he.settings.consentSupportAssisted}</InfoStrip>
        <p className="field__help">{he.settings.consentNoRetroactive}</p>
      </Section>

      {/* C — unsubscribe wording (AC-B3). The core is a constant; only the wrapper is editable. */}
      <Section title={he.settings.sections.unsubscribe}>
        <p className="field__label">{he.settings.unsubscribeAddressLabel}</p>
        <Machine value={`cust-${data.tenant.slug}+unsub-<אישי לכל נמען>@…`} />
        <p className="field__help">{he.settings.unsubscribeAddressHelp}</p>

        <p className="field__label">{he.settings.unsubscribeWords}</p>
        <ul className="word-list">
          {UNSUBSCRIBE_WORDS.map((word) => <li key={word}>{word}</li>)}
        </ul>
        <p className="field__help">{he.settings.unsubscribeWordsHelp}</p>

        <TextArea
          label={he.settings.unsubscribeIntro}
          help={he.settings.unsubscribeIntroHelp}
          rows={2} value={unsubscribeIntro}
          onChange={(e) => setUnsubscribeIntro(e.currentTarget.value)}
        />

        <p className="field__label">{he.settings.footerPreview}</p>
        <pre className="paste-block paste-block--compact">{footerPreview}</pre>
      </Section>

      {/* D — the daily digest (D9, built). */}
      <AssistantSettingsSection />

      <Section title={he.settings.sections.notifications}>
        <Checkbox
          label={<>{he.settings.digestEnabledLabel} — {he.settings.digestEnabledHelp}</>}
          checked={digestEnabled} onChange={setDigestEnabled}
        />
        {digestEnabled ? (
          <TextField
            label={he.settings.digestHourLabel} help={he.settings.digestHourHelp}
            type="number" min={0} max={23} step={1} dir="ltr"
            value={digestHourLocal}
            onChange={(e) => {
              const n = Number(e.currentTarget.value);
              if (Number.isInteger(n) && n >= 0 && n <= 23) setDigestHourLocal(n);
            }}
          />
        ) : null}
      </Section>

      {/* E — the addresses, with a copy button each and a one-line purpose. */}
      <Section title={he.settings.sections.addresses}>
        <ul className="address-list">
          {data.addresses.map((address) => (
            <li key={address.kind}>
              <span className="address-list__purpose">
                {address.kind === 'subscribe' ? he.settings.addressSubscribe : he.settings.addressBare}
              </span>
              <span className="with-copy">
                <Machine value={address.address} />
                <CopyButton value={address.address} label={he.shell.copy}
                  toastMessage={he.shell.copied} />
              </span>
            </li>
          ))}
        </ul>
      </Section>

      <IntegrationsSettingsSection />

      {/*
        F — the customer-connected Google Drive tier.

        `drive.error?.isNotFound` means the feature is OFF (`GOOGLE_CONNECT_ENABLED=false` —
        architecture §7 control 11: the connect routes are absent from the manifest-driven surface
        entirely while it is off), rendered as "the settings tile is hidden while it is off"
        LITERALLY: the section returns null, not an error card, because a 404 here is a normal,
        expected state. Any OTHER load failure still gets a real `<ErrorState>` — collapsing that
        into the same silent-hide as "feature off" would violate §0 rule 1 (nothing about the
        connection is ever inferred from silence): a customer who legitimately has this tier must
        never see it vanish indistinguishably from a customer who never had it.
      */}
      {!(drive.error?.isNotFound) ? (
        <Section
          title={he.drive.sectionTitle}
          action={drive.data?.status === 'active' || drive.data?.status === 'degraded' || drive.data?.status === 'revoked'
            ? <DriveStatusTag state={drive.data.status === 'revoked' ? 'reconnect' : 'connected'} />
            : null}
        >
          {drive.loading && !drive.data ? <Loading label={he.shell.loading} /> : null}
          {drive.error && !drive.error.isNotFound ? (
            <ErrorState title={he.errors.loadFailed} onRetry={drive.refetch} retryLabel={he.errors.retry} />
          ) : null}

          {drive.data && driveOutcome && driveOutcome !== 'connected' && driveOutcome !== 'partial_consent' ? (
            <DriveOAuthReturnNotice outcome={driveOutcome} onRetry={() => void startDriveConnect()} />
          ) : null}
          {driveBlocked ? <DriveBlockedNotice onRetry={() => void startDriveConnect()} /> : null}

          {/* R16-8 / QA4-01: every card below is chosen by `status`, never by `connected` -- the API
              sends `connected:false` for `degraded` and `revoked` (it means "status is active"). */}
          {drive.data && (drive.data.status === null || drive.data.status === 'retired') ? (
            <DriveNotConnectedCard onConnect={() => void startDriveConnect()} busy={driveConnectBusy} />
          ) : null}

          {drive.data && (drive.data.status === 'active' || drive.data.status === 'degraded') ? (
            <DriveConnectedCard
              accountEmail={drive.data.accountEmail}
              accountType={drive.data.accountType}
              connectedAt={drive.data.connectedAt}
              filesStillCentral={drive.data.filesStillCentral}
              lastErrorCode={drive.data.lastErrorCode}
              onDisconnect={() => setDriveDialog('disconnect')}
              onSwap={() => setDriveDialog('swap')}
            />
          ) : null}

          {drive.data && drive.data.status === 'revoked' ? (
              <DriveReconnectCard
                accountEmail={drive.data.accountEmail}
                onReconnect={() => void startDriveConnect()}
                onFinalDisconnect={() => setDriveDialog('final')}
              />
            ) : null}
        </Section>
      ) : null}

      <div className="settings-save">
        <Button variant="primary" loading={busy} onClick={() => void save()}>{he.settings.save}</Button>
      </div>

      <Modal
        open={driveDialog !== null}
        title={
          driveDialog === 'disconnect' ? he.drive.disconnectTitle
            : driveDialog === 'final' ? he.drive.finalDisconnectTitle
              : he.drive.swapTitle
        }
        onClose={() => setDriveDialog(null)}
        footer={(
          <>
            <Button variant="secondary" onClick={() => setDriveDialog(null)}>
              {driveDialog === 'swap' ? he.drive.swapCancel : he.drive.disconnectCancel}
            </Button>
            {/* `primary`, never `destructive`, on ALL THREE confirms — UX §3's note 3:
                "disconnect is a reversible, safe action... reserve red for things that lose
                data; this loses nothing." A swap is modelled as the same disconnect-then-connect
                invariant (§6.6), so it gets the same weight. */}
            <Button
              variant="primary"
              loading={driveDialogBusy}
              onClick={() => void confirmDriveDialog()}
            >
              {driveDialog === 'disconnect' ? he.drive.disconnectConfirm
                : driveDialog === 'final' ? he.drive.finalDisconnectConfirm
                  : he.drive.swapConfirm}
            </Button>
          </>
        )}
      >
        {driveDialog === 'swap'
          ? <DriveSwapDialogBody accountEmail={drive.data?.accountEmail ?? null} />
          : <DriveDisconnectDialogBody variant={driveDialog === 'final' ? 'final' : 'disconnect'} />}
      </Modal>
    </>
  );
}
