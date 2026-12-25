/**
 * apps/web/src/pages/Inbound.tsx — UX §2.8.
 *
 * THE RULE THIS SCREEN IS BUILT AROUND, and it is security-load-bearing:
 *
 *   > A row quarantined for **failed sender verification has no approve action. None.** The only
 *   > actions are `מחיקה` and `דיווח לתמיכה`. Offering "I know this address, let it through"
 *   > would hand the owner a one-click way to defeat AC-I2 under social pressure.
 *
 * **Round 11 RT3-03 amended this** (`docs/design/13-orchestrator-decisions.md`,
 * `docs/design/11-ux-flows.md` §2.8's updated paragraph): the cheap, silent "trust this address"
 * toggle the rule above forbids is still nowhere on this screen. What exists now is a SEPARATE,
 * individually-audited operator override — release — shown as an override everywhere it leaves a
 * trace (this screen's row, the consent certificate), never as an ordinary approval. The allowlist
 * offered on tab 2 (identity verified, intent low-confidence) is unaffected and unchanged.
 *
 * The server enforces the plain-approve prohibition from underneath, unchanged: `file_requests`
 * has `CHECK (dmarc_result = 'pass')`, so a message that failed verification still has no row for
 * the ordinary approve path to act on. Release is a different code path entirely
 * (`domain/inbound/release.ts`) that re-runs every OTHER control and overrides only the auth gate,
 * individually, per message, with a permanent audit trail.
 *
 * THE CONTRACT GAP THIS SCREEN USED TO WORK AROUND IS CLOSED (release-UI gap list item 1,
 * migration 0180): `GET /api/inbound`'s `QuarantineRow` now carries `releasedAt`/`dismissedAt`/
 * `releasedBy`/`releaseOutcome`, persisted server-side at release/dismiss time — a reload shows
 * the SAME disposition the session that performed the action already showed. The session-local
 * `disposition` map below is KEPT, deliberately: it is what the "did" cell and the action gating
 * fall back to for the instant between a release/dismiss response and this screen's next
 * `refetch()` landing, before the server row itself carries the disposition yet. `resolveDisposition`
 * below is the one place that reconciles the two, and it always prefers the SERVER's row over the
 * local map once the server has an answer.
 */
import { useState } from 'react';
import { useSearchParams } from 'react-router-dom';
import { Link } from 'react-router-dom';
import { Machine, UserText } from '../lib/bidi.tsx';
import {
  Button, Checkbox, EmptyState, ErrorState, Loading, Modal, TextField,
} from '../components/primitives.tsx';
import { DataTable, Tabs, type Column } from '../components/data.tsx';
import { InfoStrip, ScreenHeader, StatusChip } from '../components/status.tsx';
import { ReleaseVerdict, VerificationVerdict } from '../components/evidence.tsx';
import {
  BulkReleaseForm, BulkReleaseResultView, BulkReleaseReview, DiagnosticsPanel,
  QuarantineDispositionNote, ReleaseExplainer,
  describeBulkReleaseError, describeDismissError, describeReleaseError,
} from '../components/quarantine.tsx';
import { main as he } from '../i18n/index.ts';
import { formatDateTime, formatNumber } from '../lib/format.ts';
import {
  api, type BulkReleaseResult, type InboundData, type InboundRow,
  type QuarantineDiagnostics, type QuarantineDismissOutcome, type QuarantineReleaseOutcome,
} from '../lib/api.ts';
import { useMe, useQuery, useToast } from '../lib/hooks.tsx';

type Tab = 'all' | 'approvals' | 'quarantine';
type Approval = InboundData['approvals'][number];
type QuarantineRow = InboundData['quarantine'][number];

/** This session's own record of what happened to a row (see the module header's note) — used as
 * the fallback until the server row itself carries the disposition; `null`/absent means "no
 * action taken here THIS SESSION yet", not "never actioned at all" (`resolveDisposition` below is
 * what tells those apart, by checking the server row first). */
type Disposition =
  | { kind: 'released'; when: string; detailWord: string; actor?: string | undefined }
  | { kind: 'dismissed'; when: string; actor?: string | undefined };

/**
 * The single place that reconciles the SERVER's own disposition (`row.releasedAt`/`dismissedAt`,
 * gap list item 1) with this session's local `disposition` map — server wins once it has an
 * answer, since it is the durable truth a reload can reproduce; the local map only covers the gap
 * before a `refetch()` has landed. `actor` prefers the resolved name gap list item 2 added
 * (`row.releasedBy`), falling back to "you" for a same-session local action whose server row has
 * not caught up yet.
 */
function resolveDisposition(
  row: QuarantineRow, disposition: Record<string, Disposition>, viewerUserId: string | null,
): Disposition | null {
  if (row.releasedAt) {
    const isViewer = row.releasedBy && viewerUserId && row.releasedBy.userId === viewerUserId;
    const local = disposition[row.quarantineId];
    return {
      kind: 'released', when: row.releasedAt,
      detailWord: row.releaseOutcome
        ? (he.inbound.releaseDetailWords[row.releaseOutcome.detail] ?? row.releaseOutcome.detail)
        : (local?.kind === 'released' ? local.detailWord : ''),
      actor: isViewer
        ? he.subscriberDetail.releasedByYou
        : (row.releasedBy?.displayName || row.releasedBy?.email || undefined),
    };
  }
  if (row.dismissedAt) return { kind: 'dismissed', when: row.dismissedAt };
  return disposition[row.quarantineId] ?? null;
}

export function InboundScreen() {
  const [params, setParams] = useSearchParams();
  const me = useMe();
  const toast = useToast();
  const tab = (params.get('tab') as Tab | null) ?? 'all';
  const data = useQuery<InboundData>('/api/inbound');
  const [remember, setRemember] = useState<Record<string, boolean>>({});
  const [busy, setBusy] = useState<string | null>(null);

  // ---- release / dismiss / bulk release, session-local disposition ---------------------------
  const [disposition, setDisposition] = useState<Record<string, Disposition>>({});

  const [releaseTarget, setReleaseTarget] = useState<QuarantineRow | null>(null);
  const [releaseBusy, setReleaseBusy] = useState(false);
  const [releaseError, setReleaseError] = useState<string | null>(null);

  const [dismissTarget, setDismissTarget] = useState<QuarantineRow | null>(null);
  const [dismissBusy, setDismissBusy] = useState(false);
  const [dismissError, setDismissError] = useState<string | null>(null);

  const [bulkOpen, setBulkOpen] = useState(false);
  const [bulkStep, setBulkStep] = useState<'form' | 'confirm' | 'result'>('form');
  const [bulkWindowHours, setBulkWindowHours] = useState(24);
  const [bulkSenderDomain, setBulkSenderDomain] = useState('');
  const [bulkAck, setBulkAck] = useState(false);
  const [bulkBusy, setBulkBusy] = useState(false);
  const [bulkError, setBulkError] = useState<string | null>(null);
  const [bulkResult, setBulkResult] = useState<BulkReleaseResult | null>(null);
  // RT4-01 rule 3 (fix round 7A): the precondition the "continue" button below gates on — fetched
  // only while the bulk dialog is open, and only for the one field this needs
  // (`authresultsVerified`); `?? false` is the fail-safe default while it is still loading.
  const bulkPrecondition = useQuery<QuarantineDiagnostics>(
    bulkOpen ? '/api/inbound/diagnostics?hours=1' : null);
  const bulkAuthresultsVerified = bulkPrecondition.data?.authresultsVerified ?? false;

  const setTab = (next: Tab) => {
    const updated = new URLSearchParams(params);
    updated.set('tab', next);
    setParams(updated, { replace: true });
  };

  const decide = async (id: string, action: 'approve' | 'reject') => {
    setBusy(id);
    try {
      const result = await api<{ kind: string; delivered?: boolean }>(
        `/api/inbound/approvals/${id}/${action}`,
        { method: 'POST', body: action === 'approve' ? { remember: remember[id] ?? false } : {} });
      // Honest about what actually happened: the trust decision is recorded, and the send only
      // claims to have happened when it did (§2.6's partial-success rule, at a phase boundary).
      toast(action === 'reject'
        ? he.inbound.rejected
        : result.delivered ? he.inbound.approved : he.inbound.approvedNotDelivered);
      data.refetch();
    } catch { toast(he.errors.saveFailed); } finally { setBusy(null); }
  };

  const runRelease = async () => {
    if (!releaseTarget) return;
    setReleaseBusy(true);
    setReleaseError(null);
    try {
      const result = await api<QuarantineReleaseOutcome>(
        `/api/inbound/quarantine/${releaseTarget.quarantineId}/release`, { method: 'POST' });
      const when = formatDateTime(new Date());
      if (result.kind === 'released') {
        const detailWord = he.inbound.releaseDetailWords[result.detail] ?? result.detail;
        setDisposition((prev) => ({
          ...prev, [releaseTarget.quarantineId]: { kind: 'released', when, detailWord },
        }));
        toast(he.inbound.released);
      } else if (result.kind === 'already_released') {
        toast(he.interpolate(he.inbound.releaseAlreadyReleased, {
          when: formatDateTime(result.releasedAt),
        }).join(''));
      } else {
        // rate_limited: the row is left UNRELEASED server-side, so it stays actionable — no
        // disposition is recorded, only a plain explanation.
        toast(he.inbound.releaseRateLimited);
      }
      setReleaseTarget(null);
      data.refetch();
    } catch (err) {
      setReleaseError(describeReleaseError(err));
    } finally {
      setReleaseBusy(false);
    }
  };

  const runDismiss = async () => {
    if (!dismissTarget) return;
    setDismissBusy(true);
    setDismissError(null);
    try {
      const result = await api<QuarantineDismissOutcome>(
        `/api/inbound/quarantine/${dismissTarget.quarantineId}/dismiss`, { method: 'POST' });
      const when = formatDateTime(new Date());
      if (result.kind === 'dismissed') {
        setDisposition((prev) => ({ ...prev, [dismissTarget.quarantineId]: { kind: 'dismissed', when } }));
      }
      toast(he.inbound.dismissed);
      setDismissTarget(null);
      data.refetch();
    } catch (err) {
      setDismissError(describeDismissError(err));
    } finally {
      setDismissBusy(false);
    }
  };

  const runBulkRelease = async () => {
    setBulkBusy(true);
    setBulkError(null);
    try {
      const result = await api<BulkReleaseResult>('/api/inbound/quarantine/release', {
        method: 'POST',
        body: {
          windowHours: bulkWindowHours,
          ...(bulkSenderDomain.trim() !== '' ? { senderDomain: bulkSenderDomain.trim() } : {}),
        },
      });
      const when = formatDateTime(new Date());
      setDisposition((prev) => {
        const next = { ...prev };
        for (const row of result.rows) {
          if (row.outcome.kind === 'released') {
            const detailWord = he.inbound.releaseDetailWords[row.outcome.detail] ?? row.outcome.detail;
            next[row.quarantineId] = { kind: 'released', when, detailWord };
          }
        }
        return next;
      });
      setBulkResult(result);
      setBulkStep('result');
      data.refetch();
    } catch (err) {
      setBulkError(describeBulkReleaseError(err));
    } finally {
      setBulkBusy(false);
    }
  };

  const closeBulk = () => {
    setBulkOpen(false);
    setBulkStep('form');
    setBulkAck(false);
    setBulkError(null);
    setBulkResult(null);
  };

  if (data.loading && !data.data) return <Loading label={he.shell.loading} />;
  if (data.error) {
    return <ErrorState title={he.errors.loadFailed} onRetry={data.refetch} retryLabel={he.errors.retry} />;
  }
  if (!data.data) return null;

  return (
    <>
      <ScreenHeader title={he.inbound.title} />

      <Tabs<Tab>
        ariaLabel={he.inbound.title}
        active={tab}
        onSelect={setTab}
        items={[
          { key: 'all', label: he.inbound.tabs.all, count: data.data.all.length },
          { key: 'approvals', label: he.inbound.tabs.approvals, count: data.data.approvals.length },
          { key: 'quarantine', label: he.inbound.tabs.quarantine, count: data.data.quarantine.length },
        ]}
      />

      {tab === 'all' ? <AllTab rows={data.data.all} /> : null}

      {tab === 'approvals' ? (
        data.data.approvals.length === 0
          ? <EmptyState title={he.empty.approvals.title} positive />
          : (
            <ul className="approval-list">
              {data.data.approvals.map((row) => (
                <ApprovalCard
                  key={row.id} row={row}
                  remember={remember[row.id] ?? false}
                  onRemember={(next) => setRemember((r) => ({ ...r, [row.id]: next }))}
                  busy={busy === row.id}
                  onApprove={() => void decide(row.id, 'approve')}
                  onReject={() => void decide(row.id, 'reject')}
                />
              ))}
            </ul>
          )
      ) : null}

      {tab === 'quarantine' ? (
        <QuarantineTab
          rows={data.data.quarantine}
          disposition={disposition}
          viewerUserId={me.user.id}
          onOpenRelease={(row) => { setReleaseError(null); setReleaseTarget(row); }}
          onOpenDismiss={(row) => { setDismissError(null); setDismissTarget(row); }}
          onOpenBulk={() => setBulkOpen(true)}
        />
      ) : null}

      {/* The footnote counter, and an honest caption for what it does and does not include. */}
      <p className="footnote">
        {he.interpolate(he.inbound.footnote, {
          n: formatNumber(data.data.footnote.droppedAtEntry),
          days: formatNumber(data.data.footnote.windowDays),
        }).join('')}
        <span className="footnote__help">{he.inbound.footnoteHelp}</span>
      </p>

      {/* The single-row release confirmation (§2.8 amended rule): what it does, what it does not
          override, and who/when it will record. */}
      <Modal
        open={releaseTarget !== null}
        title={he.inbound.releaseTitle}
        onClose={() => { setReleaseTarget(null); setReleaseError(null); }}
        footer={(
          <>
            <Button variant="secondary" onClick={() => { setReleaseTarget(null); setReleaseError(null); }}>
              {he.inbound.releaseCancel}
            </Button>
            <Button variant="primary" loading={releaseBusy} data-autofocus onClick={() => void runRelease()}>
              {he.inbound.releaseConfirm}
            </Button>
          </>
        )}
      >
        <ReleaseExplainer />
        {releaseTarget ? (
          <p className="release-explainer__actor">
            {he.interpolate(he.inbound.releaseActorLine, {
              actor: <UserText key="actor" value={me.user.displayName || me.user.email} />,
              when: formatDateTime(new Date()),
            }).map((part, i) => <span key={i}>{part as React.ReactNode}</span>)}
          </p>
        ) : null}
        {releaseError ? <InfoStrip tone="warn"><p role="alert">{releaseError}</p></InfoStrip> : null}
      </Modal>

      {/* Dismiss — the quiet path: no action taken, a lighter confirmation. */}
      <Modal
        open={dismissTarget !== null}
        title={he.inbound.dismissTitle}
        onClose={() => { setDismissTarget(null); setDismissError(null); }}
        footer={(
          <>
            <Button variant="secondary" onClick={() => { setDismissTarget(null); setDismissError(null); }}>
              {he.inbound.dismissCancel}
            </Button>
            <Button variant="destructive" loading={dismissBusy} data-autofocus onClick={() => void runDismiss()}>
              {he.inbound.dismissConfirm}
            </Button>
          </>
        )}
      >
        <p>{he.inbound.dismissBody}</p>
        {dismissError ? <InfoStrip tone="warn"><p role="alert">{dismissError}</p></InfoStrip> : null}
      </Modal>

      {/* Bulk release — behind a SECOND confirmation (form → review) on top of the single-row one. */}
      <Modal
        open={bulkOpen}
        title={bulkStep === 'result' ? he.inbound.bulkReleaseResultTitle
          : bulkStep === 'confirm' ? he.inbound.bulkReleaseReviewTitle : he.inbound.bulkReleaseTitle}
        onClose={closeBulk}
        width={640}
        footer={bulkStep === 'form' ? (
          <>
            <Button variant="secondary" onClick={closeBulk}>{he.inbound.releaseCancel}</Button>
            {/* RT4-01 rule 3: the precondition gates "continue" exactly like the acknowledgement
                already did — checked first, since a checked box cannot make an unverified
                deployment's bulk release safe. */}
            {!bulkAuthresultsVerified ? (
              <Button variant="primary" disabled disabledReason={he.inbound.bulkReleaseRequiresVerified}>
                {he.inbound.bulkReleaseContinue}
              </Button>
            ) : bulkAck ? (
              <Button variant="primary" data-autofocus onClick={() => setBulkStep('confirm')}>
                {he.inbound.bulkReleaseContinue}
              </Button>
            ) : (
              <Button variant="primary" disabled disabledReason={he.inbound.bulkReleaseAck}>
                {he.inbound.bulkReleaseContinue}
              </Button>
            )}
          </>
        ) : bulkStep === 'confirm' ? (
          <>
            <Button variant="secondary" onClick={() => setBulkStep('form')}>{he.inbound.bulkReleaseBack}</Button>
            <Button variant="primary" loading={bulkBusy} data-autofocus onClick={() => void runBulkRelease()}>
              {he.inbound.bulkReleaseConfirm}
            </Button>
          </>
        ) : (
          <Button variant="secondary" data-autofocus onClick={closeBulk}>{he.inbound.bulkReleaseClose}</Button>
        )}
      >
        {bulkStep === 'form' ? (
          <BulkReleaseForm
            windowHours={bulkWindowHours} onWindowHoursChange={setBulkWindowHours}
            senderDomain={bulkSenderDomain} onSenderDomainChange={setBulkSenderDomain}
            acknowledged={bulkAck} onAcknowledge={setBulkAck}
            authresultsVerified={bulkAuthresultsVerified}
          />
        ) : bulkStep === 'confirm' ? (
          <>
            <BulkReleaseReview windowHours={bulkWindowHours} senderDomain={bulkSenderDomain} />
            {bulkError ? <InfoStrip tone="warn"><p role="alert">{bulkError}</p></InfoStrip> : null}
          </>
        ) : (
          bulkResult ? <BulkReleaseResultView result={bulkResult} /> : null
        )}
      </Modal>
    </>
  );
}

function AllTab({ rows }: { rows: InboundRow[] }) {
  const columns: Column<InboundRow>[] = [
    {
      key: 'at', header: he.inbound.columns.at,
      cell: (row) => <span className="num">{formatDateTime(row.receivedAt)}</span>,
    },
    {
      key: 'from', header: he.inbound.columns.from, primary: true, stackedAs: 'headline',
      // "as presented" — the column header says so, because an unverified From is a claim.
      cell: (row) => <Machine value={row.fromAddress} truncate />,
    },
    {
      key: 'to', header: he.inbound.columns.to,
      cell: (row) => <Machine value={row.recipient} truncate />,
    },
    {
      key: 'what', header: he.inbound.columns.what,
      cell: (row) => (row.intent
        ? (he.inbound.intents[row.intent] ?? he.inbound.intents['unknown'])
        : <UserText value={row.subject} />),
    },
    {
      key: 'did', header: he.inbound.columns.did, stackedAs: 'beneath',
      cell: (row) => (row.status === 'quarantined'
        ? <StatusChip status="QUARANTINED" />
        : <span>{he.inbound.outcomes[row.status] ?? row.status}</span>),
    },
  ];

  if (rows.length === 0) return <EmptyState title={he.empty.inbound.title} />;
  return (
    <DataTable caption={he.inbound.title} columns={columns} rows={rows} rowKey={(row) => row.id} />
  );
}

function QuarantineTab({
  rows, disposition, viewerUserId, onOpenRelease, onOpenDismiss, onOpenBulk,
}: {
  rows: QuarantineRow[];
  disposition: Record<string, Disposition>;
  viewerUserId: string | null;
  onOpenRelease: (row: QuarantineRow) => void;
  onOpenDismiss: (row: QuarantineRow) => void;
  onOpenBulk: () => void;
}) {
  const [diagnosticsOpen, setDiagnosticsOpen] = useState(false);
  const [diagnosticsHours, setDiagnosticsHours] = useState(24);
  const diagnostics = useQuery<QuarantineDiagnostics>(
    diagnosticsOpen ? `/api/inbound/diagnostics?hours=${diagnosticsHours}` : null);

  const columns: Column<QuarantineRow>[] = [
    {
      key: 'at', header: he.inbound.columns.at,
      cell: (row) => <span className="num">{formatDateTime(row.quarantinedAt)}</span>,
    },
    {
      key: 'from', header: he.inbound.columns.from, primary: true, stackedAs: 'headline',
      cell: (row) => <Machine value={row.fromAddress} truncate />,
    },
    {
      key: 'identity', header: he.files.auditColumns.identity,
      cell: (row) => <VerificationVerdict verdict={row.dmarc} />,
    },
    {
      key: 'did', header: he.inbound.columns.did, stackedAs: 'beneath',
      cell: (row) => {
        const disp = resolveDisposition(row, disposition, viewerUserId);
        return (
          <div className="cell-status">
            <StatusChip status="QUARANTINED" />
            {disp ? (
              <QuarantineDispositionNote
                kind={disp.kind} when={disp.when} actor={disp.actor}
                detailWord={disp.kind === 'released' ? disp.detailWord : undefined}
              />
            ) : null}
          </div>
        );
      },
    },
  ];

  return (
    <>
      {/* Collapsible, open by default. The framing is deliberate: quarantine is GOOD news. */}
      <details className="explainer" open>
        <summary>{he.inbound.quarantineExplainerTitle}</summary>
        <p>{he.inbound.quarantineExplainer}</p>
        {/* The sentence an owner can point at when a customer pushes back — Round 11's amended
            version: still no cheap "trust this address" toggle, ever. */}
        <p><strong>{he.inbound.quarantineNoApprove}</strong></p>
      </details>

      {rows.length > 0 ? (
        <div className="row-actions">
          <Button variant="secondary" size="sm" onClick={onOpenBulk}>{he.inbound.bulkReleaseAction}</Button>
        </div>
      ) : null}

      {rows.length === 0 ? (
        <EmptyState title={he.empty.quarantine.title} body={he.empty.quarantine.body} positive />
      ) : (
        <DataTable
          caption={he.inbound.tabs.quarantine}
          columns={columns}
          rows={rows}
          rowKey={(row) => row.quarantineId}
          actions={(row) => {
            // Once a disposition is known — from the SERVER row (a reload) or this session's own
            // local map — it is already shown in the "did" cell, so no further action is offered.
            if (resolveDisposition(row, disposition, viewerUserId)) return null;
            return (
              <div className="row-actions">
                <Button variant="secondary" size="sm" onClick={() => onOpenRelease(row)}>
                  {he.inbound.releaseAction}
                </Button>
                <Button variant="quiet" size="sm" onClick={() => onOpenDismiss(row)}>
                  {he.inbound.dismissAction}
                </Button>
              </div>
            );
          }}
        />
      )}

      {/* The bring-up diagnostic (S-3 item 1 / RT3-01 / N-2) — a collapsed technical strip, same
          pattern as the broadcast report's "אימות שליחה" (BroadcastReport.tsx). */}
      <details className="tech-strip" onToggle={(e) => setDiagnosticsOpen(e.currentTarget.open)}>
        <summary>{he.inbound.diagnosticsTitle}</summary>
        <p className="preview-caption">{he.inbound.diagnosticsIntro}</p>
        <TextField
          label={he.inbound.diagnosticsWindowLabel} type="number" min={1} max={720} dir="ltr"
          value={diagnosticsHours}
          onChange={(e) => {
            const n = Number(e.currentTarget.value);
            if (Number.isInteger(n) && n >= 1 && n <= 720) setDiagnosticsHours(n);
          }}
        />
        {diagnostics.loading && !diagnostics.data ? <Loading label={he.shell.loading} /> : null}
        {diagnostics.error ? (
          <ErrorState title={he.errors.loadFailed} onRetry={diagnostics.refetch} retryLabel={he.errors.retry} />
        ) : null}
        {diagnostics.data ? <DiagnosticsPanel data={diagnostics.data} /> : null}
      </details>
    </>
  );
}

function ApprovalCard({
  row, remember, onRemember, busy, onApprove, onReject,
}: {
  row: Approval; remember: boolean; onRemember: (next: boolean) => void;
  busy: boolean; onApprove: () => void; onReject: () => void;
}) {
  return (
    <li className="approval-card">
      <div className="approval-card__head">
        <Machine value={row.requesterEmail} />
        <span className="num muted">{formatDateTime(row.requestedAt)}</span>
      </div>
      <p className="approval-card__file">
        <Link to={`/files/${row.fileId}`} className="cell-link"><UserText value={row.fileName} /></Link>
      </p>
      {/* Ordinarily `pass` — the schema makes anything else unrepresentable UNLESS this row is an
          operator-released override (`authTrustBasis`), in which case `dmarc` can legitimately be
          `fail` and the green verified badge must never render (release-UI gap list item 3, same
          rule as the file ledger and the consent certificate). */}
      <p className="approval-card__identity">
        {he.files.auditColumns.identity}: {row.authTrustBasis === 'operator_release'
          ? <ReleaseVerdict verdict={row.dmarc} />
          : <VerificationVerdict verdict={row.dmarc} />}
      </p>
      <div className="approval-card__actions">
        <Checkbox label={he.inbound.approveRemember} checked={remember} onChange={onRemember} />
        <Button variant="primary" size="sm" loading={busy} onClick={onApprove}>
          {he.inbound.approve}
        </Button>
        <Button variant="destructive" size="sm" onClick={onReject}>{he.inbound.reject}</Button>
      </div>
    </li>
  );
}
