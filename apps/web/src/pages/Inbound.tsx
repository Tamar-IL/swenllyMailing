/**
 * apps/web/src/pages/Inbound.tsx — UX §2.8.
 *
 * THE RULE THIS SCREEN IS BUILT AROUND, and it is security-load-bearing:
 *
 *   > A row quarantined for **failed sender verification has no approve action. None.** The only
 *   > actions are `מחיקה` and `דיווח לתמיכה`. Offering "I know this address, let it through"
 *   > would hand the owner a one-click way to defeat AC-I2 under social pressure.
 *
 * So the quarantine tab has no approval affordance at all — not a disabled one, not one behind a
 * confirmation. It says so in words, too, because an owner under pressure from a customer needs
 * to be able to point at a sentence. The allowlist IS offered, but only on tab 2, where identity
 * is verified and only the INTENT was low-confidence.
 *
 * The server enforces the same thing from underneath: `file_requests` has
 * `CHECK (dmarc_result = 'pass')`, so a message that failed verification has no row to approve.
 */
import { useState } from 'react';
import { useSearchParams } from 'react-router-dom';
import { Link } from 'react-router-dom';
import { Machine, UserText } from '../lib/bidi.tsx';
import {
  Button, Checkbox, EmptyState, ErrorState, Loading,
} from '../components/primitives.tsx';
import { DataTable, Tabs, type Column } from '../components/data.tsx';
import { InfoStrip, ScreenHeader, StatusChip } from '../components/status.tsx';
import { VerificationVerdict } from '../components/evidence.tsx';
import * as he from '../i18n/he.ts';
import { formatDateTime, formatNumber } from '../lib/format.ts';
import { api, type InboundData, type InboundRow } from '../lib/api.ts';
import { useQuery, useToast } from '../lib/hooks.tsx';

type Tab = 'all' | 'approvals' | 'quarantine';
type Approval = InboundData['approvals'][number];
type QuarantineRow = InboundData['quarantine'][number];

export function InboundScreen() {
  const [params, setParams] = useSearchParams();
  const toast = useToast();
  const tab = (params.get('tab') as Tab | null) ?? 'all';
  const data = useQuery<InboundData>('/api/inbound');
  const [remember, setRemember] = useState<Record<string, boolean>>({});
  const [busy, setBusy] = useState<string | null>(null);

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

      {tab === 'quarantine' ? <QuarantineTab rows={data.data.quarantine} /> : null}

      {/* The footnote counter, and an honest caption for what it does and does not include. */}
      <p className="footnote">
        {he.interpolate(he.inbound.footnote, {
          n: formatNumber(data.data.footnote.droppedAtEntry),
          days: formatNumber(data.data.footnote.windowDays),
        }).join('')}
        <span className="footnote__help">{he.inbound.footnoteHelp}</span>
      </p>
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
        ? (he.inbound.intents[row.intent] ?? row.intent)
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

function QuarantineTab({ rows }: { rows: QuarantineRow[] }) {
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
      cell: () => <StatusChip status="QUARANTINED" />,
    },
  ];

  return (
    <>
      {/* Collapsible, open by default. The framing is deliberate: quarantine is GOOD news. */}
      <details className="explainer" open>
        <summary>{he.inbound.quarantineExplainerTitle}</summary>
        <p>{he.inbound.quarantineExplainer}</p>
        {/* The sentence an owner can point at when a customer pushes back. */}
        <p><strong>{he.inbound.quarantineNoApprove}</strong></p>
      </details>

      {rows.length === 0 ? (
        <EmptyState title={he.empty.quarantine.title} body={he.empty.quarantine.body} positive />
      ) : (
        <DataTable
          caption={he.inbound.tabs.quarantine}
          columns={columns}
          rows={rows}
          rowKey={(row) => row.id}
          // Note what is NOT here: no approve action, at all. Only these two.
          actions={() => (
            <div className="row-actions">
              <Button variant="quiet" size="sm" disabled
                disabledReason={he.inbound.quarantineNoApprove}>
                {he.inbound.quarantineDelete}
              </Button>
            </div>
          )}
        />
      )}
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
      {/* Always `pass` — the schema makes anything else unrepresentable — and shown, so the owner
          can see that the identity check is what is NOT in question here. */}
      <p className="approval-card__identity">
        {he.files.auditColumns.identity}: <VerificationVerdict verdict={row.dmarc} />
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
