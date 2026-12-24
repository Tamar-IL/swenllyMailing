/**
 * apps/web/src/pages/Broadcasts.tsx — the list (UX §2.5).
 *
 * The one non-obvious behaviour: **a paced send is a first-class state, not a spinner.** Decision
 * F6 — on Brevo's free tier a 1,000-person broadcast is a four-day operation — so a broadcast in
 * flight shows an honest `נשלחו 300 מתוך 1,000` line right in the list. A silent multi-day send
 * with a spinner would manufacture exactly the distrust this whole design exists to prevent.
 */
import { Link } from 'react-router-dom';
import { UserText } from '../lib/bidi.tsx';
import { EmptyState, ErrorState, Loading } from '../components/primitives.tsx';
import { DataTable, type Column } from '../components/data.tsx';
import { InfoStrip, ScreenHeader } from '../components/status.tsx';
import { BroadcastsSubnav } from '../components/subnav.tsx';
import { PacedProgress } from '../components/narration.tsx';
import { canResend, useCopies } from '../components/automationCopies.tsx';
import * as hg from '../i18n/heGrowth.ts';
import { Button } from '../components/primitives.tsx';
import { IconPlus } from '../components/icons.tsx';
import { pauseView } from '../lib/ft2.ts';
import * as he from '../i18n/he.ts';
import { formatDateTime, formatNumber } from '../lib/format.ts';
import type { BroadcastSummary, HomeData } from '../lib/api.ts';
import { useQuery } from '../lib/hooks.tsx';

export function BroadcastsScreen() {
  const list = useQuery<{ rows: BroadcastSummary[]; nextCursor: string | null }>('/api/broadcasts');
  const home = useQuery<HomeData>('/api/home');
  const copies = useCopies();

  const columns: Column<BroadcastSummary>[] = [
    {
      key: 'subject', header: he.broadcasts.columns.subject, primary: true, stackedAs: 'headline',
      cell: (row) => (
        <>
        <Link to={`/broadcasts/${row.id}`} className="cell-link">
          {/* An owner-written subject may be Hebrew or Latin: dir="auto" resolves it (§6.4 r2). */}
          <UserText value={row.subject} />
        </Link>
        {row.aiAssisted === true && row.status === 'draft' ? <>{' '}<span className="chip-neutral">{he.broadcasts.assistantChip}</span></> : null}
        </>
      ),
    },
    {
      key: 'status', header: he.broadcasts.columns.status, stackedAs: 'beneath',
      cell: (row) => (
        <span className={`bstatus bstatus--${row.status}`}>
          {he.broadcasts.statuses[row.status] ?? row.status}
        </span>
      ),
    },
    {
      key: 'sentAt', header: he.broadcasts.columns.sentAt,
      cell: (row) => {
        if (row.status === 'scheduled' && row.scheduledAt) return <span className="num">{he.interpolate(hg.copies.scheduledFor, { when: formatDateTime(row.scheduledAt) }).join('')}</span>;
        if (row.heldUntil) return <span className="num">{he.interpolate(hg.copies.held, { when: formatDateTime(row.heldUntil) }).join('')}</span>;
        const at = row.completedAt ?? row.startedAt;
        return at ? <span className="num">{formatDateTime(at)}</span> : <span className="muted">—</span>;
      },
    },
    {
      key: 'recipients', header: he.broadcasts.columns.recipients,
      cell: (row) => <span className="num">{formatNumber(row.paced.total)}</span>,
    },
    {
      key: 'delivered', header: he.broadcasts.columns.delivered,
      cell: (row) => <span className="num">{formatNumber(row.outcomes.delivered)}</span>,
    },
    {
      key: 'bounced', header: he.broadcasts.columns.bounced,
      cell: (row) => <span className="num">{formatNumber(row.outcomes.bounced)}</span>,
    },
    {
      key: 'complained', header: he.broadcasts.columns.complained,
      cell: (row) => <span className="num">{formatNumber(row.outcomes.complained)}</span>,
    },
  ];

  const active = list.data?.rows.find((r) => r.status === 'sending' || r.status === 'paused');

  return (
    <>
      <ScreenHeader
        title={he.broadcasts.title}
        actions={(
          // Primary action reachable without scrolling (§2.5).
          <Link to="/broadcasts/new" className="btn btn--primary btn--md">
            <IconPlus size={18} />{he.broadcasts.newBroadcast}
          </Link>
        )}
      />

      <BroadcastsSubnav />
      {copies.dialogs}

      {/* F6, made visible: a send in flight is narrated, not spun. */}
      {active ? (
        <div className="card">
          <p className="card__title"><UserText value={active.subject} /></p>
          <PacedProgress
            sent={active.paced.sent}
            total={active.paced.total}
            estimatedCompletionAt={active.paced.estimatedCompletionAt}
          />
        </div>
      ) : null}

      {list.data?.rows.some((r) => r.status === 'paused') ? (
        <InfoStrip tone="warn">
          <p><strong>{he.pausedBroadcast.title}</strong></p>
          <p>{he.pausedBroadcast.body}</p>
          <ul>
            {list.data.rows.filter((r) => r.status === 'paused').map((r) => {
              const pause = pauseView(r);
              return (
                <li key={r.id}>
                  <UserText value={r.subject} />{' — '}
                  {pause.label}{' '}
                  {he.pausedBroadcast.sentLine(pause.received)}{' '}
                  {pause.resumable ? (
                    <Link to={`/broadcasts/new?draft=${r.id}`} className="btn btn--sm">
                      {pause.continuesSameList ? he.pausedBroadcast.continueRemaining(pause.remaining) : he.pausedBroadcast.reviewAgain}
                    </Link>
                  ) : pause.continuesSameList ? he.pausedBroadcast.ownerInactiveWaiting(pause.remaining) : null}
                </li>
              );
            })}
          </ul>
        </InfoStrip>
      ) : null}

      {list.loading && !list.data ? <Loading label={he.shell.loading} /> : null}
      {list.error ? (
        <ErrorState title={he.errors.loadFailed} onRetry={list.refetch} retryLabel={he.errors.retry} />
      ) : null}

      {list.data && list.data.rows.length === 0 ? (
        <EmptyState
          title={he.empty.broadcasts.title}
          body={he.interpolate(he.empty.broadcasts.body, {
            n: formatNumber(home.data?.counters.active ?? 0),
          }).join('')}
          action={<Link to="/broadcasts/new" className="btn btn--primary btn--sm">
            {he.broadcasts.writeFirst}
          </Link>}
        />
      ) : null}

      {list.data && list.data.rows.length > 0 ? (
        <DataTable
          caption={he.broadcasts.title}
          columns={columns}
          rows={list.data.rows}
          rowKey={(row) => row.id}
          actions={(row) => (
            <div className="row-actions">
              <Button variant="quiet" size="sm" loading={copies.busy === `duplicate:${row.id}`}
                aria-label={`${hg.copies.duplicate}: ${row.subject}`} onClick={() => copies.duplicate(row.id)}>{hg.copies.duplicate}</Button>
              {canResend(row.status) ? (
                <Button variant="quiet" size="sm" aria-label={`${hg.copies.resend}: ${row.subject}`} onClick={() => copies.askResend(row.id)}>{hg.copies.resend}</Button>
              ) : null}
            </div>
          )}
        />
      ) : null}
    </>
  );
}
