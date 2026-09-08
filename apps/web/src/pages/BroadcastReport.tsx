/**
 * apps/web/src/pages/BroadcastReport.tsx — UX §2.5, the per-broadcast report.
 *
 * L6 lives here: **outcomes as consequences, not metrics.** Every tile carries a sentence saying
 * what it means for the OWNER (`הכתובת לא קיימת או התיבה מלאה. הוסרו אוטומטית מהרשימה.`), the
 * headline is a sentence rather than a chart, and the screen states out loud that opens and
 * clicks do not exist here and why:
 *
 *   > `אין כאן "נפתחו" ו"הוקלקו". תוכנות הסינון חוסמות את המדידה הזו, ולכן היא הייתה משקרת לכם.`
 *
 * Naming the absence is a trust move; a silent gap reads as a missing feature.
 *
 * `מי לא קיבל` is the other half of AC-B5's suppression, made visible — otherwise the owner
 * watches their list shrink and concludes we are losing their subscribers.
 */
import { Link, useParams } from 'react-router-dom';
import { Machine, UserText } from '../lib/bidi.tsx';
import { EmptyState, ErrorState, Loading } from '../components/primitives.tsx';
import { DataTable, Pair, PairGrid, type Column } from '../components/data.tsx';
import { InfoStrip, ScreenHeader, Section } from '../components/status.tsx';
import { MailPreview } from '../components/evidence.tsx';
import { PacedProgress } from '../components/narration.tsx';
import { IconCheck } from '../components/icons.tsx';
import * as he from '../i18n/he.ts';
import { formatDateTime, formatNumber } from '../lib/format.ts';
import type { BroadcastReport } from '../lib/api.ts';
import { useQuery } from '../lib/hooks.tsx';

type Failure = BroadcastReport['failures'][number];

export function BroadcastReportScreen() {
  const { id } = useParams<{ id: string }>();
  const report = useQuery<BroadcastReport>(id ? `/api/broadcasts/${id}` : null);

  if (report.loading && !report.data) return <Loading label={he.shell.loading} />;
  if (report.error) {
    return report.error.isNotFound
      ? <ErrorState title={he.errors.notFound} />
      : <ErrorState title={he.errors.loadFailed} onRetry={report.refetch} retryLabel={he.errors.retry} />;
  }
  if (!report.data) return null;
  const data = report.data;
  const o = data.outcomes;

  const failureColumns: Column<Failure>[] = [
    {
      key: 'email', header: he.subscribers.columns.email, primary: true, stackedAs: 'headline',
      cell: (row) => <Machine value={row.email} truncate />,
    },
    {
      key: 'status', header: he.broadcasts.columns.status, stackedAs: 'beneath',
      cell: (row) => he.subscribers.lastMessage[row.status] ?? row.status,
    },
    {
      key: 'reason', header: 'הסיבה',
      cell: (row) => (row.reason ? <UserText value={row.reason} /> : <span className="muted">—</span>),
    },
    {
      key: 'at', header: he.broadcasts.columns.sentAt,
      cell: (row) => (row.at
        ? <span className="num">{formatDateTime(row.at)}</span>
        : <span className="muted">—</span>),
    },
  ];

  return (
    <>
      <ScreenHeader
        title={data.subject}
        chip={(
          <span className={`bstatus bstatus--${data.status}`}>
            {he.broadcasts.statuses[data.status] ?? data.status}
          </span>
        )}
      />

      {/* 1. A headline SENTENCE, not a chart. */}
      <p className="report-headline">
        {he.interpolate(he.broadcasts.reportHeadline, {
          n: formatNumber(data.paced.total),
          delivered: formatNumber(o.delivered),
        }).join('')}
      </p>

      {data.status === 'sending' || data.status === 'paused' ? (
        <PacedProgress
          sent={data.paced.sent} total={data.paced.total}
          estimatedCompletionAt={data.paced.estimatedCompletionAt}
        />
      ) : null}

      {/* 2. Four outcome tiles, each with what it MEANS for the owner (L6). */}
      <div className="tiles tiles--outcomes">
        <OutcomeTile value={o.delivered} copy={he.broadcasts.outcomes.delivered} />
        <OutcomeTile value={o.bounced} copy={he.broadcasts.outcomes.bounced} />
        <OutcomeTile value={o.complained} copy={he.broadcasts.outcomes.complained} />
        <OutcomeTile value={o.queued} copy={he.broadcasts.outcomes.queued} />
      </div>

      {/* The absence, named. */}
      <InfoStrip>{he.broadcasts.noOpens}</InfoStrip>

      {/* 3. Exactly what the recipients got. */}
      <Section title={he.broadcasts.whatTheyGot}>
        <p className="preview-caption">{he.composer.previewCaption}</p>
        <MailPreview mode="rendered" subject={data.subject} body={data.bodyText} />
      </Section>

      {/* 4. Who did not get it, and why — with AC-B5's suppression explained. */}
      <Section title={he.broadcasts.whoDidntGet}>
        {data.failures.length === 0 ? (
          <EmptyState title={he.empty.broadcastFailures.title} positive />
        ) : (
          <>
            <InfoStrip tone="warn">{he.broadcasts.suppressionNote}</InfoStrip>
            <DataTable
              caption={he.broadcasts.whoDidntGet}
              columns={failureColumns}
              rows={data.failures}
              rowKey={(row) => row.email}
            />
          </>
        )}
      </Section>

      {/* 5. AC-B2's evidence: a plain label, the technical detail collapsed inside it. */}
      <Section title={he.broadcasts.sendVerification}>
        <details className="tech-strip">
          <summary>{he.broadcasts.sendVerification}</summary>
          <PairGrid>
            <Pair label={he.composer.confirmFields.lint}>
              {data.lintStatus === 'pass'
                ? <span className="verdict__pass"><IconCheck size={14} />{he.composer.confirmLintPassed}</span>
                : he.broadcasts.statuses[data.status] ?? data.lintStatus}
            </Pair>
            <Pair label={he.settings.commercialLabel}>
              {data.hasAdvertisingLabel ? he.subscriberDetail.verified : he.subscriberDetail.notVerified}
            </Pair>
            <Pair label={he.settings.identityLine}>
              {data.hasSenderIdentification ? he.subscriberDetail.verified : he.subscriberDetail.notVerified}
            </Pair>
            <Pair label={he.settings.sections.unsubscribe}>
              {data.hasOptoutInstructions ? he.subscriberDetail.verified : he.subscriberDetail.notVerified}
            </Pair>
          </PairGrid>
        </details>
      </Section>

      {/* 6. Removals that followed this send. */}
      <Section title={he.broadcasts.unsubscribesHere}>
        {data.unsubscribes.length === 0 ? (
          <p className="muted">—</p>
        ) : (
          <ul className="plain-list">
            {data.unsubscribes.map((row) => (
              <li key={row.email}>
                <Machine value={row.email} />
                <span className="num muted"> · {formatDateTime(row.at)}</span>
              </li>
            ))}
          </ul>
        )}
      </Section>

      <p className="detail-back">
        <Link to="/broadcasts" className="btn btn--text btn--sm">{he.broadcasts.title}</Link>
      </p>
    </>
  );
}

function OutcomeTile({ value, copy }: { value: number; copy: { label: string; meaning: string } }) {
  return (
    <div className="tile tile--static">
      <span className="tile__value num">{formatNumber(value)}</span>
      <span className="tile__label">{copy.label}</span>
      <span className="tile__meaning">{copy.meaning}</span>
    </div>
  );
}
