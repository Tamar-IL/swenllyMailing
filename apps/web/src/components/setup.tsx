/**
 * apps/web/src/components/setup.tsx — the FT-2 Phase 3 setup surfaces (doc 21 §1/§2.3, visual 23 §3.3):
 * the four-step checklist, the slim progress strip, and the always-visible `הגדרה ידנית` button.
 *
 * Everything here reads `useSetup()` and nothing else: state and subtext counts both come from
 * `GET /api/setup`.
 */
import { useEffect, useRef, useState } from 'react';
import { Link, useLocation } from 'react-router-dom';
import { Machine } from '../lib/bidi.tsx';
import { StepCheck, StepRing } from './icons.tsx';
import { Button, ErrorState, Field, Loading } from './primitives.tsx';
import { api } from '../lib/api.ts';
import { main as he } from '../i18n/index.ts';
import { setupWords as hs } from '../i18n/index.ts';
import { firstHour } from '../i18n/index.ts';
import { formatDate, formatNumber, plural } from '../lib/format.ts';
import { useIsOwner, useQuery, useToast } from '../lib/hooks.tsx';
import { useAssistantOptional } from '../lib/assistant.tsx';
import { assistantWords } from '../i18n/index.ts';
const ha = assistantWords.a;
import {
  isFinished, SETUP_STEPS, stepHref, stepsForPath, useSetup, useSetupOptional,
  type SetupState, type SetupStatus, type SetupStep, type SetupStepState,
} from '../lib/setup.tsx';

// ---------------------------------------------------------------------------------------------
// The manual-setup button (founder requirement: always available, text label, never in a menu)
// ---------------------------------------------------------------------------------------------

/**
 * Takes the owner to the Home checklist and puts focus on it. It works with no assistant: the
 * checklist is the manual path. Where the assistant is usable it ALSO records the choice
 * (`PATCH /api/setup/mode`, doc 23 §15.6) without waiting, and says so with a toast; a failed PATCH is
 * silent (the owner has already left). The label never changes and the button is never disabled.
 */
export function ManualSetupButton({ className = '' }: { className?: string }) {
  const setup = useSetupOptional();
  const assistant = useAssistantOptional();
  const toast = useToast();
  if (!useIsOwner()) return null;   // setting up belongs to the owner; an editor's request would be refused
  return (
    <Link
      to="/#setup" className={`btn btn--secondary btn--md setup-manual ${className}`.trim()}
      onClick={() => {
        if (!assistant?.usable || !setup) return;
        void setup.setMode('manual');
        toast(ha.mode.toManualToast);
      }}
    >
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
// Row subtext (doc 21 §2.3). Counts and names ride on the setup read itself.
// ---------------------------------------------------------------------------------------------

function recipientsSub(s: SetupStepState, commitAvailable: boolean): string | null {
  const t = hs.stepSub.recipients;
  const fill = (tpl: string, v: Record<string, string>) => he.interpolate(tpl, v).join('');
  if (s.status === 'expired') {
    // While commit is unavailable the hold was ours: neutral copy that never blames the owner.
    if (!commitAvailable) return s.expiredAt ? fill(t.expiredHeldOn, { when: formatDate(s.expiredAt) }) : t.expiredHeld;
    return s.expiredAt ? fill(t.expiredOn, { when: formatDate(s.expiredAt) }) : t.expired;
  }
  if (s.status === 'skipped') return t.skipped;
  if (s.status === 'not_started') return t.notStarted;
  if (s.status === 'in_progress') {
    // A staged list waits for the owner, and its row opens it; otherwise the held one.
    if (s.openBatchId || !s.held) return t.waitingNoCount;
    const saved = s.savedCount ?? 0;
    return s.held.waitingForApproval ? firstHour.approval.setup(saved) : firstHour.approval.setupYours(saved, s.readyExpiresAt ? formatDate(s.readyExpiresAt) : '');
  }
  const n = formatNumber(s.savedCount ?? 0);
  // Founder F-H: people who signed up by email are a list the owner already has.
  if (s.savedCount === null && typeof s.activeSubscribers === 'number') {
    return fill(t.signedUp, { n: formatNumber(s.activeSubscribers) });
  }
  if (s.savedCount === null) return t.savedNoDetail;
  return fill(t.sent, { n, m: formatNumber(s.confirmedCount ?? 0) });
}

function rowSub(s: SetupStepState, commitAvailable: boolean): React.ReactNode {
  switch (s.step) {
    case 'recipients': return recipientsSub(s, commitAvailable);
    case 'groups': {
      const t = hs.stepSub.groups;
      if (s.status === 'done') return plural(s.count, { one: t.doneOne, two: t.doneTwo, many: t.doneMany });
      return s.status === 'skipped' ? t.skipped : t.optional;
    }
    case 'template': {
      const t = hs.stepSub.template;
      if (s.status === 'done' && s.latestName) return <bdi dir="auto">{s.latestName}</bdi>;
      if (s.status === 'done') return plural(s.count, { one: t.doneOne, two: t.doneTwo, many: t.doneMany });
      if (s.status === 'in_progress') return t.unsaved;
      return s.status === 'skipped' ? t.skipped : t.optional;
    }
    case 'test_email': {
      const t = hs.stepSub.testEmail;
      // The address the test REALLY went to (critic 77 P3-S3), never the owner's login by assumption.
      const withAddress = (tpl: string, to: string) => he.interpolate(tpl, { address: <Machine key="a" value={to} /> })
        .map((part, i) => <span key={i}>{part as React.ReactNode}</span>);
      if (s.status === 'done') return s.confirmedTo ? withAddress(t.done, s.confirmedTo) : t.doneNoAddress;
      if (s.status === 'in_progress') return s.pendingTest?.sentTo ? withAddress(t.waitingAt, s.pendingTest.sentTo) : t.waiting;
      if (s.status === 'skipped') return t.skipped;
      return t.notStarted;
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

function StepRow({ s, index, current, busy, commitAvailable, onSkip, onOpen }: {
  s: SetupStepState; index: number; current: boolean;
  busy: boolean; commitAvailable: boolean; onSkip: (skipped: boolean) => void;
  /** In assistant mode a row click is an app-generated turn plus its card (doc 21 §2.3); absent = the real link. */
  onOpen?: () => void;
}) {
  const name = hs.stepName[s.step];
  // An expired step can be skipped too (doc 24 P3-S1): with commit off, every saved list expires, and
  // the owner must not be left in a loop. The API honours a skip made after the expiry.
  const canSkip = s.status !== 'done';
  const skipped = s.status === 'skipped';
  const title = he.interpolate(hs.setupList.stepTitle, { n: formatNumber(index + 1), name }).join('');
  return (
    <li className={`setup-row setup-row--${s.status}${current ? ' is-current' : ''}`} data-step={s.step}>
      <Link
        to={stepHref(s)}
        className="setup-row__link"
        aria-current={current ? 'step' : undefined}
        onClick={onOpen ? (e) => {
          // Only a plain left click opens the panel; ctrl/meta/shift/middle keep the browser's "open in new tab" (review 89 m8).
          if (e.button !== 0 || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return;
          e.preventDefault(); onOpen();
        } : undefined}
      >
        <SetupGlyph status={s.status} />
        <span className="setup-row__text">
          <span className="setup-row__title"><bdi dir="auto">{title}</bdi></span>
          <span className="setup-row__sub">{rowSub(s, commitAvailable)}</span>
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
  const { status, setup, refetch, busyStep, setSkipped, setMode: ctxSetMode } = useSetup();
  const location = useLocation();
  const toast = useToast();
  const heading = useRef<HTMLHeadingElement>(null);
  const assistant = useAssistantOptional();
  const [switching, setSwitching] = useState(false);
  const [modeError, setModeError] = useState(false);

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

  // Mode as WORDS (doc 23 §15.6): only while the assistant is usable; otherwise nothing about modes renders.
  const showMode = Boolean(assistant?.usable) && (setup.mode === 'assistant' || setup.mode === 'manual');
  const inAssistantMode = showMode && setup.mode === 'assistant';
  const goAssistant = async () => {
    if (!assistant || switching) return;
    setSwitching(true);
    const effective = await ctxSetMode('assistant');
    setSwitching(false);
    // The assistant became unavailable meanwhile: nothing visible happens except the control going away.
    if (effective === 'manual') return;
    setModeError(effective === null);
    if (effective !== null) toast(ha.mode.toast);
    assistant.openPanel();
  };

  return (
    <section className="checklist setup-list" id="setup" aria-labelledby="setup-title">
      <div className="checklist__head">
        <h3 className="checklist__title" id="setup-title" tabIndex={-1} ref={heading}>{hs.setupList.title}</h3>
        {showMode && !inAssistantMode ? (
          <button type="button" className="btn btn--secondary btn--sm" aria-busy={switching || undefined} onClick={() => void goAssistant()}>
            {ha.mode.toAssistant}
          </button>
        ) : null}
        {showMode ? <p className="checklist__mode">{inAssistantMode ? ha.mode.isAssistant : ha.mode.isManual}</p> : null}
        {showMode && modeError ? <p className="setup-mode-err" role="status">{ha.mode.saveFailed}</p> : null}
      </div>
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
      <SenderAsk />
      <ol className="setup-rows" aria-label={hs.setupList.regionLabel}>
        {setup.steps.map((s, i) => (
          <StepRow
            key={s.step} s={s} index={i} current={setup.nextStep === s.step}
            busy={busyStep === s.step} commitAvailable={setup.commitAvailable} onSkip={(skipped) => void onSkip(s.step, skipped)}
            {...(inAssistantMode && assistant ? { onOpen: () => { assistant.appendStepTurn(s.step); if (location.pathname !== '/start') assistant.openPanel({ welcome: false }); } } : {})}
          />
        ))}
      </ol>
    </section>
  );
}

// ---------------------------------------------------------------------------------------------
// The sender details: the law wants them under every campaign, so they are asked for before the first one is written
// ---------------------------------------------------------------------------------------------

const SENDER_SAVED = 'swenlly:sender-saved';

/** `card`: in the assistant's opening, where it goes away once answered. Otherwise a line of the checklist. */
export function SenderAsk({ card = false }: { card?: boolean }) {
  const { pathname } = useLocation();
  const toast = useToast();
  const settings = useQuery<{ settings: { senderIdentityLine: string } }>('/api/settings');
  const [line, setLine] = useState('');
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState(false);
  const box = useRef<HTMLInputElement>(null);
  const refetch = useRef(settings.refetch); refetch.current = settings.refetch;
  useEffect(() => {
    const on = () => refetch.current();
    window.addEventListener(SENDER_SAVED, on);
    return () => window.removeEventListener(SENDER_SAVED, on);
  }, []);
  const saved = settings.data?.settings?.senderIdentityLine;
  if (saved === undefined) return null;
  const t = firstHour.senderAsk;
  if (saved.trim() !== '') {
    return card ? null : <p className="setup-list__address"><span className="setup-glyph setup-glyph--done"><StepCheck size={16} /></span>{t.ready}</p>;
  }
  if (!card && pathname === '/start') return null;   // asked once, in the conversation itself

  const save = async () => {
    if (busy) return;
    if (line.trim() === '') { box.current?.focus(); return; }
    setBusy(true); setFailed(false);
    try {
      await api('/api/settings', { method: 'PATCH', body: { senderIdentityLine: line.trim() } });
      toast(t.saved);
      window.dispatchEvent(new Event(SENDER_SAVED));
    } catch { setFailed(true); } finally { setBusy(false); }
  };
  return (
    <form className={`sender-ask${card ? ' msg msg--card sys-card' : ''}`} onSubmit={(e) => { e.preventDefault(); void save(); }}>
      <p className="sender-ask__title">{t.title}</p>
      <p className="footnote">{t.about}</p>
      <Field label={t.label} help={t.example} error={failed ? t.failed : null}>
        {({ id, describedBy, invalid }) => (
          <input ref={box} id={id} className="input" dir="auto" maxLength={200} value={line} aria-describedby={describedBy} aria-invalid={invalid || undefined} onChange={(e) => setLine(e.currentTarget.value)} />
        )}
      </Field>
      <Button variant="secondary" loading={busy} onClick={() => void save()}>{t.save}</Button>
    </form>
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
        <Link to={stepHref(setup.steps.find((x) => x.step === next)!)} className="btn btn--secondary btn--sm">{hs.setupStrip.next}</Link>
        <button type="button" className="btn btn--quiet btn--sm" onClick={dismissStrip}>{hs.setupStrip.dismiss}</button>
      </div>
    </div>
  );
}
