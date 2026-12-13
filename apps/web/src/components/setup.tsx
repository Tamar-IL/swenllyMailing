/**
 * apps/web/src/components/setup.tsx — the FT-2 Phase 3 setup surfaces (doc 21 §1/§2.3, visual 23 §3.3):
 * the four-step checklist, the slim progress strip, and the always-visible `הגדרה ידנית` button.
 *
 * Everything here reads `useSetup()` and nothing else for progress. The only second source is
 * `GET /api/imports`, and only for the recipients row's SUBTEXT (counts), never for its state.
 */
import { useEffect, useRef, useState } from 'react';
import { Link, useLocation } from 'react-router-dom';
import { Machine } from '../lib/bidi.tsx';
import { StepCheck, StepRing } from './icons.tsx';
import { ErrorState, Loading } from './primitives.tsx';
import * as he from '../i18n/he.ts';
import * as hs from '../i18n/heSetup.ts';
import { formatDate, formatNumber, plural } from '../lib/format.ts';
import { api } from '../lib/api.ts';
import type { ImportBatch } from '../lib/api.ts';
import { useMe, useToast } from '../lib/hooks.tsx';
import {
  isFinished, SETUP_STEPS, stepsForPath, useSetup,
  type SetupState, type SetupStatus, type SetupStep, type SetupStepState,
} from '../lib/setup.tsx';

// ---------------------------------------------------------------------------------------------
// The manual-setup button (founder requirement: always available, text label, never in a menu)
// ---------------------------------------------------------------------------------------------

/**
 * Takes the owner to the Home checklist and puts focus on it. It works today with no assistant:
 * the checklist is the manual path. Phase 5 may add the toast of doc 21 §11 here; the label never changes.
 */
export function ManualSetupButton({ className = '' }: { className?: string }) {
  return (
    <Link to="/#setup" className={`btn btn--secondary btn--md setup-manual ${className}`.trim()}>
      {hs.setupNav.manualButton}
    </Link>
  );
}

// ---------------------------------------------------------------------------------------------
// Glyphs (visual 23 §3.3): word + shape + colour
// ---------------------------------------------------------------------------------------------

export function SetupGlyph({ status }: { status: SetupStatus }) {
  if (status === 'done') return <span className="setup-glyph setup-glyph--done"><StepCheck size={16} /></span>;
  if (status === 'not_started') return <span className="setup-glyph setup-glyph--idle"><StepRing size={16} /></span>;
  if (status === 'in_progress') {
    // A half-filled disc: the inline-start half is solid. It does not mirror (it is a fill, not a direction).
    return (
      <span className="setup-glyph setup-glyph--progress">
        <svg width="16" height="16" viewBox="0 0 16 16" aria-hidden focusable="false">
          <circle cx="8" cy="8" r="5.5" fill="none" stroke="currentColor" strokeWidth="2" />
          <path d="M8 4.2a3.8 3.8 0 0 0 0 7.6Z" fill="currentColor" />
        </svg>
      </span>
    );
  }
  // skipped and expired share the dashed ring; the WORD tells them apart (visual 23 §3.3, C3)
  return (
    <span className="setup-glyph setup-glyph--dashed">
      <svg width="16" height="16" viewBox="0 0 16 16" aria-hidden focusable="false">
        <circle cx="8" cy="8" r="5.5" fill="none" stroke="currentColor" strokeWidth="2" strokeDasharray="3 2.4" />
      </svg>
    </span>
  );
}

// ---------------------------------------------------------------------------------------------
// Row subtext (doc 21 §2.3). Counts come from the imports API for step 1 only.
// ---------------------------------------------------------------------------------------------

type OpenBatch = Pick<ImportBatch, 'status' | 'counts' | 'readyExpiresAt' | 'progress'>;

function recipientsSub(s: SetupStepState, open: OpenBatch[] | null): string | null {
  const t = hs.stepSub.recipients;
  const fill = (tpl: string, v: Record<string, string>) => he.interpolate(tpl, v).join('');
  const num = (n: number | undefined) => formatNumber(n ?? 0);
  if (s.status === 'expired') return t.expired;
  if (s.status === 'skipped') return t.skipped;
  if (s.status === 'not_started') return t.notStarted;
  if (s.status === 'in_progress') {
    const waiting = open?.find((b) => b.status !== 'ready' && b.status !== 'committing');
    const n = waiting?.counts['new'];
    return n === undefined ? t.waitingNoCount : fill(t.waiting, { n: num(n) });
  }
  // done
  const held = open?.find((b) => b.status === 'ready');
  if (held) {
    const when = s.readyExpiresAt ?? held.readyExpiresAt;
    return when
      ? fill(t.held, { n: num(held.counts['new']), when: formatDate(when) })
      : fill(t.heldNoDate, { n: num(held.counts['new']) });
  }
  const sending = open?.find((b) => b.status === 'committing');
  if (sending) return fill(t.sent, { n: num(sending.counts['new']), m: num(sending.progress.confirmed) });
  return t.savedNoDetail;
}

function rowSub(s: SetupStepState, open: OpenBatch[] | null, ownerEmail: string): React.ReactNode {
  switch (s.step) {
    case 'recipients': return recipientsSub(s, open);
    case 'groups': {
      const t = hs.stepSub.groups;
      if (s.status === 'done') return plural(s.count, { one: t.doneOne, two: t.doneTwo, many: t.doneMany });
      return s.status === 'skipped' ? t.skipped : t.optional;
    }
    case 'template': {
      const t = hs.stepSub.template;
      if (s.status === 'done') return plural(s.count, { one: t.doneOne, two: t.doneTwo, many: t.doneMany });
      if (s.status === 'in_progress') return t.unsaved;
      return s.status === 'skipped' ? t.skipped : t.optional;
    }
    case 'test_email': {
      const t = hs.stepSub.testEmail;
      const address = <Machine key="a" value={ownerEmail} />;
      const withAddress = (tpl: string) => he.interpolate(tpl, { address })
        .map((part, i) => <span key={i}>{part as React.ReactNode}</span>);
      if (s.status === 'done') return withAddress(t.done);
      if (s.status === 'in_progress') return t.waiting;
      if (s.status === 'skipped') return t.skipped;
      return withAddress(t.notStarted);
    }
  }
}

// ---------------------------------------------------------------------------------------------
// The checklist (Home)
// ---------------------------------------------------------------------------------------------

function Segments({ setup }: { setup: SetupState }) {
  return (
    <div className="setup-segs" aria-hidden="true">
      {setup.steps.map((s) => <span key={s.step} className={`setup-seg setup-seg--${s.status}`} />)}
    </div>
  );
}

function StepRow({ s, index, current, open, busy, onSkip }: {
  s: SetupStepState; index: number; current: boolean; open: OpenBatch[] | null;
  busy: boolean; onSkip: (skipped: boolean) => void;
}) {
  const me = useMe();
  const name = hs.stepName[s.step];
  // `expired` is re-opened by going to the screen; a stored skip cannot outrank it (the API says so).
  const canSkip = s.status !== 'done' && s.status !== 'expired';
  const skipped = s.status === 'skipped';
  const title = he.interpolate(hs.setupList.stepTitle, { n: formatNumber(index + 1), name }).join('');
  return (
    <li className={`setup-row setup-row--${s.status}${current ? ' is-current' : ''}`} data-step={s.step}>
      <Link
        to={hs.stepPath[s.step]}
        className="setup-row__link"
        aria-current={current ? 'step' : undefined}
      >
        <SetupGlyph status={s.status} />
        <span className="setup-row__text">
          <span className="setup-row__title"><bdi dir="auto">{title}</bdi></span>
          <span className="setup-row__sub">{rowSub(s, open, me.tenant.ownerEmail)}</span>
        </span>
        <span className="setup-row__state">{hs.stateWord[s.status]}</span>
      </Link>
      {canSkip ? (
        <button
          type="button" className="btn btn--quiet btn--sm setup-row__skip" disabled={busy}
          aria-label={he.interpolate(skipped ? hs.setupList.unskipAria : hs.setupList.skipAria, { name }).join('')}
          onClick={() => onSkip(!skipped)}
        >
          {skipped ? hs.setupList.unskip : hs.setupList.skip}
        </button>
      ) : null}
    </li>
  );
}

/**
 * The four-step checklist. Rendered by Home while setup is incomplete (the caller decides). The
 * heading takes focus when the owner arrives through `הגדרה ידנית` (`/#setup`).
 */
export function SetupChecklist() {
  const { status, setup, refetch, busyStep, setSkipped } = useSetup();
  const location = useLocation();
  const toast = useToast();
  const heading = useRef<HTMLHeadingElement>(null);
  const [open, setOpen] = useState<OpenBatch[] | null>(null);
  const recipients = setup?.steps.find((s) => s.step === 'recipients')?.status;

  // Counts for the first row's subtext only. A failure here costs a sentence, never the checklist.
  useEffect(() => {
    if (recipients !== 'done' && recipients !== 'in_progress') { setOpen(null); return; }
    let live = true;
    api<{ imports: OpenBatch[] }>('/api/imports')
      .then((r) => { if (live) setOpen(r.imports); })
      .catch(() => { if (live) setOpen(null); });
    return () => { live = false; };
  }, [recipients]);

  const arrived = status === 'ready' && location.hash === '#setup';
  useEffect(() => {
    if (!arrived) return;
    heading.current?.focus();
    heading.current?.scrollIntoView?.({ block: 'start' });
  }, [arrived, location.key]);

  if (status === 'loading') return <Loading label={he.shell.loading} />;
  if (status === 'error') {
    return <ErrorState title={hs.setupList.loadFailed} onRetry={refetch} retryLabel={he.errors.retry} />;
  }
  if (status === 'forbidden' || !setup) return null;

  const onSkip = async (step: SetupStep, skipped: boolean) => {
    if (!(await setSkipped(step, skipped))) toast(hs.setupList.skipFailed);
  };

  return (
    <section className="checklist setup-list" id="setup" aria-labelledby="setup-title">
      <h3 className="checklist__title" id="setup-title" tabIndex={-1} ref={heading}>{hs.setupList.title}</h3>
      <p className="setup-list__progress" aria-live="polite">
        {he.interpolate(hs.setupList.progress, {
          done: formatNumber(setup.completedCount), total: formatNumber(setup.total),
        }).join('')}
      </p>
      <Segments setup={setup} />
      <p className="setup-list__address">
        <span className="setup-glyph setup-glyph--done"><StepCheck size={16} /></span>
        {hs.setupList.addressReady}
      </p>
      <ol className="setup-rows" aria-label={hs.setupList.regionLabel}>
        {setup.steps.map((s, i) => (
          <StepRow
            key={s.step} s={s} index={i} current={setup.nextStep === s.step} open={open}
            busy={busyStep === s.step} onSkip={(skipped) => void onSkip(s.step, skipped)}
          />
        ))}
      </ol>
    </section>
  );
}

// ---------------------------------------------------------------------------------------------
// The progress strip (doc 21 §1, visual 23 §3.4 last paragraph)
// ---------------------------------------------------------------------------------------------

/** Shown on the screens of an unfinished step until setup is complete or the owner hides it for this session. */
export function SetupStrip() {
  const { status, setup, stripDismissed, dismissStrip } = useSetup();
  const { pathname } = useLocation();
  if (status !== 'ready' || !setup || setup.complete || setup.nextStep === null || stripDismissed) return null;
  const here = stepsForPath(pathname);
  const unfinishedHere = setup.steps.some((s) => here.includes(s.step) && !isFinished(s.status));
  if (!unfinishedHere) return null;

  const next = setup.nextStep;
  const text = he.interpolate(hs.setupStrip.text, {
    n: formatNumber(SETUP_STEPS.indexOf(next) + 1), total: formatNumber(setup.total), name: hs.stepName[next],
  }).join('');
  return (
    <div className="setup-strip" role="region" aria-label={hs.setupStrip.label}>
      <p className="setup-strip__text">{text}</p>
      <div className="setup-strip__actions">
        <Link to={hs.stepPath[next]} className="btn btn--secondary btn--sm">{hs.setupStrip.next}</Link>
        <button type="button" className="btn btn--quiet btn--sm" onClick={dismissStrip}>{hs.setupStrip.dismiss}</button>
      </div>
    </div>
  );
}
