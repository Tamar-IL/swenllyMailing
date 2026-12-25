/**
 * apps/web/src/pages/Home.tsx — UX §2.1, "the single most important screen in the product".
 *
 * It answers one question in one glance: *is the thing working, and did anything happen?* The
 * five regions are in the flows doc's order and each is conditional in the way it specifies:
 *
 *   1  the first-run checklist, which REMOVES ITSELF once all three steps are done
 *   2  the action strip — only the true conditions, in severity order
 *   3  four counters, each with a label, a number and a one-line human meaning
 *   4  the activity feed, or the explicit-quiet card (L8) — never blank space
 *   5  the side rail: the addresses, the paste-ready invitation, the self-test
 *
 * L2 lives here and is a PERMANENT feature, not onboarding scaffolding: the quiet-state card
 * re-opens it at any time (§2.1F).
 */
import * as message from '../i18n/message.he.ts';
import { useMemo, useState } from 'react';
import { Link } from 'react-router-dom';
import { Machine } from '../lib/bidi.tsx';
import { Button, CopyButton, EmptyState, ErrorState, Loading } from '../components/primitives.tsx';
import { FilterChips } from '../components/data.tsx';
import {
  ActionStripCard, ConsentModeChip, ScreenHeader, Section, StatTile,
} from '../components/status.tsx';
import { FeedList, SelfTestNarration } from '../components/narration.tsx';
import { DriveHomeDegradedCard, DriveHomeReconnectCard, driveHomeCardKind } from '../components/drive.tsx';
import { IconCheck, IconMail, IconPlus } from '../components/icons.tsx';
import { SetupChecklist } from '../components/setup.tsx';
import { useSetup } from '../lib/setup.tsx';
import { main as he } from '../i18n/index.ts';
import { firstHour } from '../i18n/index.ts';
import { daysUntil, formatDateTime, formatNumber, formatTime } from '../lib/format.ts';
import { api } from '../lib/api.ts';
import { useAccess } from '../lib/access.ts';
import { useMe, useNow, useQuery } from '../lib/hooks.tsx';
import type { DriveConnection, FeedPage, HomeData, SelfTestState } from '../lib/api.ts';
import { ScreenLink } from '../components/refused.tsx';

type Category = 'all' | 'subscribe' | 'broadcast' | 'file' | 'blocked';

export function HomeScreen() {
  const me = useMe();
  const now = useNow(30_000);
  const [category, setCategory] = useState<Category>('all');

  const setup = useSetup();
  const may = useAccess(), owner = may.owner;   // setting up, the self-test and Drive are the owner's
  const home = useQuery<HomeData>('/api/home');
  const feed = useQuery<FeedPage>(!may.people ? null : category === 'all' ? '/api/activity' : `/api/activity?category=${category}`);
  // Drive connection tier — CONTRACT GAP (see components/drive.tsx's own header): `/api/home`
  // does not carry a drive field, so this fetches the already-contracted status route directly
  // rather than inventing an additive `HomeData` field the architecture doc never named. A 404
  // (feature off) is silently absorbed — `driveStatus.data` simply stays `null`, same as any
  // tenant that has never connected, which is the correct rendering either way (nothing).
  const driveStatus = useQuery<DriveConnection>(owner ? '/api/integrations/drive' : null);

  const invitation = useMemo(() => message.signupInvitation(me.tenant.displayName, me.addresses.subscribe),
    [me.tenant.displayName, me.addresses.subscribe]);

  if (home.loading && !home.data) return <Loading label={he.shell.loading} />;
  if (home.error && !home.data) {
    return <ErrorState title={he.errors.loadFailed} onRetry={home.refetch} retryLabel={he.errors.retry} />;
  }
  if (!home.data) return null;

  const { counters, actionStrip, checklist, lastActivityAt } = home.data;
  const quietDays = lastActivityAt ? daysUntil(new Date(), new Date(lastActivityAt)) : null;
  const hasEvents = (feed.data?.events.length ?? 0) > 0;
  // QA3-01 gate ("smaller findings"): this used to check only `revoked`/`retired` (`retired` was
  // provably unreachable — see `driveHomeCardKind`'s own doc comment) and never rendered anything
  // for `degraded` at all, so UX §6.5's "Drive is full" card never appeared however long the
  // condition persisted. `driveHomeCardKind` is the one place this predicate lives now.
  const driveCardKind = driveHomeCardKind(driveStatus.data?.status ?? null);

  return (
    <>
      <ScreenHeader title={he.home.title} chip={owner ? <ConsentModeChip mode={home.data.consentMode} /> : undefined} />

      {/* Region 1 — removed permanently once complete, rather than lingering as a banner. */}
      {/* Region 1 (FT-2 Phase 3): the four setup steps while setup is incomplete. When setup is
          complete, or this user has none (not the owner), or it cannot be read, the original
          first-run checklist below stays exactly as it was. While it loads, neither shows (no flash). */}
      {setup.status === 'loading' ? null
        : setup.status === 'error' || (setup.status === 'ready' && !setup.setup?.complete)
          ? <SetupChecklist />
          : owner && !checklist.complete ? <Checklist data={home.data} /> : null}

      {/* Region 2 — conditional cards, only when true. */}
      {actionStrip.length > 0 || driveCardKind !== null ? (
        <div className="action-strip">
          {actionStrip.map((card) => <ActionStripCard key={card.kind} card={card} />)}
          {/* Drive connection tier, UX §3.3 point 4 (dead) / §6.5 (degraded — QA3-01 gate): both
              rendered from the `/api/integrations/drive` fetch above, not from `/api/home`'s own
              action strip — see this file's own header comment for why. */}
          {driveCardKind === 'reconnect' ? <DriveHomeReconnectCard /> : null}
          {driveCardKind === 'degraded'
            ? <DriveHomeDegradedCard lastErrorCode={driveStatus.data?.lastErrorCode ?? null} />
            : null}
        </div>
      ) : null}

      {/* Region 3 — four tiles. Each has a meaning line; `StatTile` throws without one. */}
      <div className="tiles">
        <StatTile
          value={counters.active} to={may.people ? '/subscribers?status=ACTIVE' : null}
          label={he.home.tiles.active.label} meaning={he.home.tiles.active.meaning}
        />
        <StatTile
          value={counters.pending} to={may.people ? '/subscribers?status=PENDING' : null}
          label={he.home.tiles.pending.label} meaning={counters.notInvited ? `${he.home.tiles.pending.meaning} ${firstHour.pace.tile(counters.notInvited)}` : he.home.tiles.pending.meaning}
        />
        <StatTile
          value={counters.broadcastsSent30d} to={may.campaigns ? '/broadcasts' : may.reports ? '/reports' : null}
          label={he.home.tiles.broadcasts.label} meaning={he.home.tiles.broadcasts.meaning}
        />
        <StatTile
          value={counters.filesSent30d} to={may.fileLog ? '/file-log' : may.files ? '/files' : null}
          label={he.home.tiles.files.label} meaning={he.home.tiles.files.meaning}
        />
      </div>

      {/* The feed names people, and the rail is for whoever helps them join. Without either, the figures are the screen. */}
      {!may.people && !may.address ? null : <div className={may.people ? 'home-columns' : undefined}>
        {/* Region 4 — the feed, or the explicit-quiet card. Never blank space (L8). */}
        {!may.people ? null : <Section title={he.home.feedTitle}>
          <FilterChips
            ariaLabel={he.home.feedTitle}
            active={category}
            onSelect={setCategory}
            items={[
              { key: 'all', label: he.home.feedFilters.all },
              { key: 'subscribe', label: he.home.feedFilters.subscribe },
              { key: 'broadcast', label: he.home.feedFilters.broadcast },
              { key: 'file', label: he.home.feedFilters.file },
              { key: 'blocked', label: he.home.feedFilters.blocked },
            ]}
          />
          {feed.loading && !feed.data ? <Loading label={he.shell.loading} /> : null}
          {feed.error ? (
            <ErrorState title={he.errors.loadFailed} onRetry={feed.refetch} retryLabel={he.errors.retry} />
          ) : null}
          {feed.data && hasEvents ? <FeedList events={feed.data.events} now={now} /> : null}
          {feed.data && !hasEvents ? <QuietCard home={home.data} quietDays={quietDays} /> : null}
        </Section>}

        {/* Region 5 — the side rail. */}
        <aside className="home-rail">
          <Section title={he.home.railAddresses}>
            <ul className="address-list">
              <li>
                <span className="address-list__purpose">{he.home.railAddressSubscribe}</span>
                <span className="with-copy">
                  <Machine value={me.addresses.subscribe} wrapAtMarks />
                  <CopyButton value={me.addresses.subscribe} label={he.shell.copy}
                    toastMessage={he.shell.copied} />
                </span>
              </li>
              <li>
                <span className="address-list__purpose">{he.home.railAddressBare}</span>
                <span className="with-copy">
                  <Machine value={me.addresses.bare} wrapAtMarks />
                  <CopyButton value={me.addresses.bare} label={he.shell.copy}
                    toastMessage={he.shell.copied} />
                </span>
              </li>
            </ul>
          </Section>

          {/* §4.10 — the replacement for a signup form. `מייל ריק` is load-bearing copy: it
              removes the "what do I write?" hesitation that kills inbound-subscribe flows. */}
          <Section
            title={he.home.railBlock}
            description={he.home.railBlockHelp}
            action={<CopyButton value={invitation} label={he.home.copyBlock}
              toastMessage={he.shell.blockCopied} />}
          >
            <pre className="paste-block paste-block--compact" dir="rtl" lang="he">{invitation}</pre>
          </Section>

          {owner ? <SelfTestPanel /> : null}
        </aside>
      </div>}
    </>
  );
}

// ---------------------------------------------------------------------------------------------
// Region 1 — the three-step checklist (§2.1A)
// ---------------------------------------------------------------------------------------------

function Checklist({ data }: { data: HomeData }) {
  const me = useMe();
  const done = [true, data.checklist.selfTestPassed, data.checklist.firstBroadcastSent]
    .filter(Boolean).length;

  return (
    <section className="checklist">
      <h3 className="checklist__title">
        {he.home.checklistTitle}{' '}
        <span className="checklist__progress">
          {he.interpolate(he.home.checklistProgress, {
            done: formatNumber(done), total: formatNumber(3),
          }).join('')}
        </span>
      </h3>

      <ol className="checklist__steps">
        <li className="checklist__step is-done">
          <span className="checklist__mark"><IconCheck size={16} /></span>
          <div>
            <p className="checklist__step-title">{he.home.step1}</p>
            <span className="with-copy">
              <Machine value={me.addresses.subscribe} />
              <CopyButton value={me.addresses.subscribe} label={he.shell.copy}
                toastMessage={he.shell.copied} />
            </span>
            <p className="checklist__step-body">{he.home.step1Body}</p>
          </div>
        </li>

        <li className={`checklist__step${data.checklist.selfTestPassed ? ' is-done' : ''}`}>
          <span className="checklist__mark">
            {data.checklist.selfTestPassed ? <IconCheck size={16} /> : <span className="checklist__ring" />}
          </span>
          <div>
            <p className="checklist__step-title">{he.home.step2}</p>
            <p className="checklist__step-body">{he.home.step2Body}</p>
            {data.checklist.selfTestAt ? (
              <p className="checklist__step-result">
                {he.home.then} {he.interpolate(he.selfTest.steps.received!, {
                  who: <Machine key="who" value={me.tenant.ownerEmail} />,
                }).map((part, i) => <span key={i}>{part as React.ReactNode}</span>)}
                {' '}<time dateTime={data.checklist.selfTestAt}>
                  {formatDateTime(data.checklist.selfTestAt)}
                </time>
              </p>
            ) : null}
          </div>
        </li>

        <li className={`checklist__step${data.checklist.firstBroadcastSent ? ' is-done' : ''}`}>
          <span className="checklist__mark">
            {data.checklist.firstBroadcastSent
              ? <IconCheck size={16} /> : <span className="checklist__ring" />}
          </span>
          <div>
            <p className="checklist__step-title">{he.home.step3}</p>
            {!data.checklist.firstBroadcastSent ? (
              <ScreenLink to="/broadcasts/new" className="btn btn--primary btn--sm">
                <IconPlus size={16} />{he.home.step3Action}
              </ScreenLink>
            ) : null}
          </div>
        </li>
      </ol>
    </section>
  );
}

// ---------------------------------------------------------------------------------------------
// Region 4's alternative — L8, explicit quiet
// ---------------------------------------------------------------------------------------------

function QuietCard({ home, quietDays }: { home: HomeData; quietDays: number | null }) {
  const lastCheck = home.heartbeat.lastInboundAt
    ? formatTime(home.heartbeat.lastInboundAt)
    : '—';

  // Two genuinely different states: "nothing has EVER happened" needs the invitation and the
  // self-test; "nothing for three days" needs reassurance that this is normal.
  if (home.lastActivityAt === null) {
    return (
      <EmptyState
        title={he.empty.homeNever.title}
        body={he.empty.homeNever.body}
        action={<Link to="#self-test" className="btn btn--secondary btn--sm">{he.selfTest.start}</Link>}
      />
    );
  }

  const copy = quietDays !== null && quietDays >= 1 ? he.empty.homeQuiet : he.empty.homeQuietToday;
  return (
    <EmptyState
      title={he.interpolate(copy.title, { days: formatNumber(quietDays ?? 0) }).join('')}
      body={he.interpolate(copy.body, { when: lastCheck }).join('')}
      action={<Link to="#self-test" className="btn btn--secondary btn--sm">{he.selfTest.start}</Link>}
    />
  );
}

// ---------------------------------------------------------------------------------------------
// L2 — the self-test, permanent and re-openable
// ---------------------------------------------------------------------------------------------

function SelfTestPanel() {
  const now = useNow(1000);
  const [armedLocally, setArmedLocally] = useState<Date | null>(null);
  const [busy, setBusy] = useState(false);
  const test = useQuery<SelfTestState>('/api/self-test', {
    // §2.1A: while the owner is on this screen the card polls every 2s, so their test mail
    // appears the moment it lands. Nothing else in the product polls this hard, and it stops
    // being expensive because the endpoint is two indexed reads.
    pollMs: 2000,
  });

  const start = async () => {
    setBusy(true);
    try {
      // Arming sends NOTHING: we cannot mail from the owner's own mailbox, and the point is that
      // they watch their own message arrive. This records "I am watching now".
      await api('/api/self-test', { method: 'POST' });
      setArmedLocally(new Date());
      test.refetch();
    } finally { setBusy(false); }
  };

  const state = test.data;
  const armedAt = state?.armedAt ? new Date(state.armedAt) : armedLocally;

  return (
    <Section title={he.selfTest.title} id="self-test">
      {!state || state.status === 'idle' ? (
        <>
          <p className="section__description">{he.home.step2Body}</p>
          <Button variant="secondary" icon={<IconMail size={18} />} loading={busy}
            onClick={() => void start()}>
            {he.selfTest.start}
          </Button>
        </>
      ) : (
        <>
          <p className="section__description">
            {he.interpolate(he.selfTest.instruction, {
              owner: <Machine key="owner" value={state.ownerEmail} />,
            }).map((part, i) => <span key={i}>{part as React.ReactNode}</span>)}
          </p>
          <span className="with-copy">
            <Machine value={state.subscribeAddress} />
            <CopyButton value={state.subscribeAddress} label={he.shell.copy}
              toastMessage={he.shell.copied} />
          </span>
          <SelfTestNarration state={state} waitingSince={armedAt} now={now} />
          {state.status === 'complete' || state.status === 'blocked' ? (
            <Button variant="secondary" size="sm" loading={busy} onClick={() => void start()}>
              {he.selfTest.restart}
            </Button>
          ) : null}
        </>
      )}
    </Section>
  );
}
