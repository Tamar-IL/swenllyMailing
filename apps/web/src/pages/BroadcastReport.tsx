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
 *
 * THE 60-SECOND CANCEL WINDOW (L9) lives here, per the design doc: "the composer closes and the
 * broadcast page shows a 60-second cancel window". `sendAt` — the real value `scheduleSend`
 * computed — arrives as router state from the composer's navigation right after scheduling, for
 * the zero-latency case (no round trip needed to show the countdown the instant the composer
 * hands off). H1 (`docs/design/13-orchestrator-decisions.md` Round 7): `GET /api/broadcasts/:id`
 * now ALSO carries the persisted `scheduledAt`, so `sendAt` below prefers that server value once
 * it has loaded — a full page reload during the window (no router state at all) still renders the
 * live countdown and the cancel button, sourced from the same field a fresh navigation uses.
 */
import { useEffect, useRef, useState } from 'react';
import { Link, useLocation, useParams } from 'react-router-dom';
import { Machine, UserText } from '../lib/bidi.tsx';
import { Button, EmptyState, ErrorState, Loading } from '../components/primitives.tsx';
import { canResend, useCopies } from '../components/automationCopies.tsx';
import { growth as hg } from '../i18n/index.ts';
import { sending as hs } from '../i18n/index.ts';
import { campaigns as hc } from '../i18n/index.ts';
import { SendingUsage } from '../components/SendingUsage.tsx';
import { DataTable, Pair, PairGrid, type Column } from '../components/data.tsx';
import { InfoStrip, ScreenHeader, Section } from '../components/status.tsx';
import { MailPreview } from '../components/evidence.tsx';
import { CancelWindow, PacedProgress } from '../components/narration.tsx';
import { IconCheck } from '../components/icons.tsx';
import { main as he } from '../i18n/index.ts';
import { preferences as hp } from '../i18n/index.ts';
import { formatDateTime, formatNumber, isLeaving, secondsUntil } from '../lib/format.ts';
import { api, type BroadcastReport, type CancelOutcome } from '../lib/api.ts';
import { useAccess } from '../lib/access.ts';
import { OwnerOnly, useNow, useQuery, useToast } from '../lib/hooks.tsx';

type Failure = BroadcastReport['failures'][number];

/** UX §2.4's documented figure — not read from the server, which has no route exposing
 * `ComposeConfig.cancelWindowSeconds` yet. Only the progress bar's fill uses it; the countdown
 * NUMBER itself always comes from the real `sendAt` the server returned. */
const CANCEL_WINDOW_SECONDS = 60;

export function BroadcastReportScreen() {
  const { id } = useParams<{ id: string }>();
  const location = useLocation();
  const toast = useToast();
  const may = useAccess(), owner = may.owner;
  const copies = useCopies();
  // Present only when this screen was reached by the composer's own navigation right after
  // scheduling (`ComposerScreen`'s `doSchedule`) — see the file header.
  const routerSendAt = (location.state as { sendAt?: string } | null)?.sendAt ?? null;
  // H1: a reload carries no router state, so start polling anyway once the FIRST fetch shows a
  // still-`scheduled` broadcast with a persisted `scheduledAt` — otherwise a reload would freeze
  // on one snapshot instead of live-ticking the same way a fresh navigation does.
  const [pollForCountdown, setPollForCountdown] = useState(Boolean(routerSendAt));
  const report = useQuery<BroadcastReport>(
    id ? `/api/broadcasts/${id}` : null, pollForCountdown ? { pollMs: 5000 } : {});
  // Prefer the server's own value once it has loaded — see the file header.
  const sendAt = report.data?.scheduledAt ?? routerSendAt;
  const now = useNow(sendAt ? 1000 : 30_000);
  const [cancelBusy, setCancelBusy] = useState(false);
  const [justCancelled, setJustCancelled] = useState(false);
  const refetchedAfterWindow = useRef(false);

  useEffect(() => {
    // A send scheduled days ahead is not polled: only one that is about to leave.
    if (!pollForCountdown && report.data?.status === 'scheduled' && report.data.scheduledAt && secondsUntil(report.data.scheduledAt, new Date()) <= 3600) {
      setPollForCountdown(true);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [pollForCountdown, report.data?.status, report.data?.scheduledAt]);

  const secondsLeft = sendAt ? secondsUntil(sendAt, now) : null;

  useEffect(() => {
    if (secondsLeft === 0 && !refetchedAfterWindow.current) {
      refetchedAfterWindow.current = true;
      report.refetch();
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [secondsLeft]);

  if (report.loading && !report.data) return <Loading label={he.shell.loading} />;
  if (report.error) {
    return report.error.isNotFound
      ? <ErrorState title={he.errors.notFound} />
      : <ErrorState title={he.errors.loadFailed} onRetry={report.refetch} retryLabel={he.errors.retry} />;
  }
  if (!report.data) return null;
  const data = report.data;
  const o = data.outcomes;

  const cancel = async () => {
    if (!id) return;
    setCancelBusy(true);
    try {
      const outcome = await api<CancelOutcome>(`/api/broadcasts/${id}/cancel`, { method: 'POST' });
      if (outcome.cancelled) { setJustCancelled(true); toast(he.broadcasts.cancelledToast); }
      report.refetch();
    } catch { toast(he.broadcasts.cancelFailed); } finally { setCancelBusy(false); }
  };

  const pending = data.status === 'scheduled' && secondsLeft !== null && secondsLeft > 0 && !justCancelled;
  // The countdown is for the last minute. A send set for later shows its date, with the same cancel.
  const later = pending && secondsLeft! > CANCEL_WINDOW_SECONDS * 2;
  const showCancelWindow = owner && pending && !later;
  const step = Boolean(data.automationId);
  const designed = Boolean(data.design);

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
      key: 'reason', header: he.broadcasts.reasonColumn,
      cell: (row) => (row.reason ? <UserText value={hp.held.reason[row.reason] ?? row.reason} /> : <span className="muted">—</span>),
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
        title={data.wordsHidden ? hc.report.stepTitle : data.subject}
        chip={(
          <>
            {step
              ? <span className="chip-neutral">{hg.copies.stepChip}</span>
              : (
                <span className={`bstatus bstatus--${data.status}`}>
                  {he.broadcasts.statuses[isLeaving(data.status, data.scheduledAt, now) ? 'leaving' : data.status] ?? data.status}
                </span>
              )}
            {data.aiAssisted === true && data.status === 'draft' && !step ? <span className="chip-neutral">{he.broadcasts.assistantChip}</span> : null}
          </>
        )}
        actions={(
          <>
            {may.campaigns ? <Button variant="secondary" loading={copies.busy === `duplicate:${data.id}`} onClick={() => copies.duplicate(data.id)}>{hg.copies.duplicate}</Button> : null}
            {owner && !step && canResend(data.status) ? <Button variant="secondary" onClick={() => copies.askResend(data.id)}>{hg.copies.resend}</Button> : null}
          </>
        )}
      />
      {copies.dialogs}

      {step ? (
        <InfoStrip>
          <p>{hg.copies.stepNote} {may.automations ? <Link to={`/automations/${data.automationId}`}>{hg.copies.stepLink}</Link> : null}</p>
        </InfoStrip>
      ) : null}
      {data.heldUntil ? <InfoStrip><p>{he.interpolate(hg.copies.held, { when: formatDateTime(data.heldUntil) }).join('')}</p></InfoStrip> : null}
      {later ? (
        <div className="card scheduled-card">
          <p>{he.interpolate(hg.copies.scheduledTitle, { when: formatDateTime(sendAt!) }).join('')}</p>
          <OwnerOnly><Button variant="secondary" loading={cancelBusy} onClick={() => void cancel()}>{he.broadcasts.cancelSend}</Button></OwnerOnly>
        </div>
      ) : null}

      {/* L9 — the single highest-value safety affordance in the product for a ₪1,000/message
          regime, shown immediately after a schedule (see the file header for why it can be
          absent on a reload). */}
      {showCancelWindow ? (
        <CancelWindow
          secondsLeft={secondsLeft!} totalSeconds={CANCEL_WINDOW_SECONDS}
          busy={cancelBusy} onCancel={() => void cancel()}
        />
      ) : null}

      {/* 1. A headline SENTENCE, not a chart. */}
      <p className="report-headline">
        {data.status === 'scheduled' || (data.status === 'draft' && data.alreadyReceived === 0) ? he.broadcasts.reportNotYet : hs.headline({
          total: data.paced.total, sent: data.paced.sent, delivered: o.delivered, queued: o.queued, cancelled: data.status === 'cancelled',
        })}
      </p>

      {(data.status === 'sending' || data.status === 'paused') && !step ? (
        <PacedProgress
          sent={data.paced.sent} total={data.paced.total}
          estimatedCompletionAt={data.paced.estimatedCompletionAt}
        />
      ) : null}

      {data.status === 'sending' && !step && data.paced.waitingOnLimit && !data.heldUntil ? <p className="footnote">{hs.waitingOnLimit}</p> : null}
      {data.status === 'sending' && !step && data.paced.nextWindowAt && !data.heldUntil ? <p className="footnote">{hc.list.nextWindow(formatDateTime(data.paced.nextWindowAt))}</p> : null}
      {(data.status === 'sending' || data.status === 'scheduled') ? <SendingUsage /> : null}

      {/* 2. Four outcome tiles, each with what it MEANS for the owner (L6). */}
      <div className="tiles tiles--outcomes">
        <OutcomeTile value={o.delivered} copy={he.broadcasts.outcomes.delivered} />
        <OutcomeTile value={o.bounced} copy={he.broadcasts.outcomes.bounced} />
        <OutcomeTile value={o.complained} copy={he.broadcasts.outcomes.complained} />
        <OutcomeTile value={o.queued} copy={he.broadcasts.outcomes.queued} />
      </div>

      {data.held && data.held.choice + data.held.pause > 0 ? (
        <InfoStrip>
          {data.held.choice > 0 ? <p>{hp.held.reportChoice(data.held.choice)}</p> : null}
          {data.held.pause > 0 ? <p>{hp.held.reportPause(data.held.pause)}</p> : null}
        </InfoStrip>
      ) : null}

      {/* The absence, named. */}
      <InfoStrip>{he.broadcasts.noOpens}</InfoStrip>

      {data.subjectB ? (
        <Section title={hg.copies.variantsTitle}>
          {data.variants && data.variants.length > 0 ? (
            <>
              <ul className="variants">
                {data.variants.map((v) => (
                  <li key={v.variant} className="variant">
                    <h3 className="variant__name">{hg.copies.variantName[v.variant]}</h3>
                    <p className="variant__subject" dir="auto">{v.subject}</p>
                    <dl className="variant__numbers">
                      {([['sent', v.sent], ['requests', v.fileRequests], ['left', v.unsubscribed], ['bounced', v.bounced], ['complained', v.complained]] as const).map(([k, n]) => (
                        <div key={k}><dt>{hg.reports.col[k]}</dt><dd className="num">{formatNumber(n)}</dd></div>
                      ))}
                    </dl>
                  </li>
                ))}
              </ul>
              <p className="footnote">{hg.copies.variantsNote}</p>
            </>
          ) : (
            <>
              <p dir="auto">{hg.copies.variantName.a}: {data.subject}</p>
              <p dir="auto">{hg.copies.variantName.b}: {data.subjectB}</p>
              <p className="footnote">{hg.copies.variantsPending}</p>
            </>
          )}
        </Section>
      ) : null}

      {/* 3. Exactly what the recipients got. */}
      <Section title={he.broadcasts.whatTheyGot}>
        {data.wordsHidden ? <p className="muted">{hc.report.wordsHidden}</p> : designed ? (
          <>
            <p className="preview-caption">{hg.copies.designedFrame}</p>
            {/* The real renderer's output, footer included; sandboxed with no script and no network. */}
            <iframe className="mail-frame" sandbox="" src={`/api/broadcasts/${data.id}/preview`} title={hg.copies.designedFrame} />
          </>
        ) : (
          <>
            <p className="preview-caption">{he.composer.previewCaption}</p>
            <MailPreview mode="rendered" subject={data.subject} body={data.bodyText} />
          </>
        )}
      </Section>

      {/* 4. Who did not get it, and why — with AC-B5's suppression explained. */}
      <Section title={he.broadcasts.whoDidntGet}>
        {data.peopleHidden ? <p className="muted">{hc.report.peopleHidden}</p> : data.failures.length === 0 ? (
          <EmptyState title={o.queued === 0 && o.delivered >= data.paced.total && data.paced.total > 0 ? he.empty.broadcastFailures.title : hs.noFailuresSoFar} positive />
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
                ? <span className="verdict__pass">{he.composer.confirmLintPassed}</span>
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
        {data.peopleHidden ? (
          <p>{hc.report.leftCount(data.unsubscribesTotal)}</p>
        ) : data.unsubscribes.length === 0 ? (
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
        {!data.peopleHidden && data.unsubscribesTotal > data.unsubscribes.length ? <p className="footnote">{hc.report.firstOf(data.unsubscribes.length, data.unsubscribesTotal)}</p> : null}
        <p className="footnote">{hc.report.leftNote}</p>
      </Section>

      <p className="detail-back">
        {may.campaigns ? <Link to="/broadcasts" className="btn btn--text btn--sm">{he.broadcasts.title}</Link>
          : may.reports ? <Link to="/reports" className="btn btn--text btn--sm">{hg.nav.reports}</Link>
          : <Link to="/automations" className="btn btn--text btn--sm">{hg.nav.automations}</Link>}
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
