/**
 * apps/web/src/pages/settings/Connections.tsx — the customer's own Google Drive, and the assistant. The Drive part was moved
 * here as it was from the one long settings page; the return from Google lands on `/settings?drive=…`, which forwards here.
 */
import { useEffect, useState } from 'react';
import { useSearchParams } from 'react-router-dom';
import { Button, ErrorState, Loading, Modal } from '../../components/primitives.tsx';
import { Section } from '../../components/status.tsx';
import {
  DriveBlockedNotice, DriveConnectedCard, DriveDisconnectDialogBody, DriveNotConnectedCard,
  DriveOAuthReturnNotice, DriveReconnectCard, DriveStatusTag, DriveSwapDialogBody,
  describeDriveConnectError, describeDriveDisconnectError, parseDriveConnectOutcome,
} from '../../components/drive.tsx';
import { main as he } from '../../i18n/index.ts';
import { api, ApiError, type DriveConnectResponse, type DriveConnection } from '../../lib/api.ts';
import { useQuery, useToast } from '../../lib/hooks.tsx';
import { IntegrationsSettingsSection } from '../../components/integrations/shared.tsx';
import { AssistantSettingsSection } from '../../components/assistantSettings.tsx';

export function ConnectionsSection() {
  const toast = useToast();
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

  return (
    <>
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

      <IntegrationsSettingsSection />
      <AssistantSettingsSection />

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
