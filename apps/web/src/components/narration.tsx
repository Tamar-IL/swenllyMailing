/**
 * apps/web/src/components/narration.tsx — the components that turn events into sentences:
 * the activity feed (L1), the self-test (L2), the lint bar (AC-B4), and the honest progress
 * indicators (L9, F6). Visual §4.5, §4.12, §4.13, §4.17, §4.18.
 *
 * `feedSentence()` is the load-bearing function in this file and the reason the API carries no
 * prose. It takes a typed event and produces Hebrew — once, in one place — so the Home feed, the
 * subscriber timeline and the self-test narration cannot describe the same event three different
 * ways. Flows §2.1D: "the feed API returns a typed event, the client renders the sentence".
 */
import { Fragment, useState, type ReactNode } from 'react';
import { Machine } from '../lib/bidi.tsx';
import { Disclosure } from './data.tsx';
import { SentMessage } from './evidence.tsx';
import {
  IconAlert, IconCheck, IconFile, IconMail, IconMegaphone, IconShield, IconUsers,
  LintBlockGlyph, LintWarnGlyph, StepCheck, StepRing,
} from './icons.tsx';
import { Button, Checkbox } from './primitives.tsx';
import { main as he } from '../i18n/index.ts';
import { sending as hs } from '../i18n/index.ts';
import {
  formatDateTime, formatDayHeader, formatNumber, formatRelative, formatSeconds, plural,
} from '../lib/format.ts';
import type { FeedEvent, LintFinding, LintSeverity, SelfTestState } from '../lib/api.ts';
import { ScreenLink } from './refused.tsx';

// ---------------------------------------------------------------------------------------------
// Feed sentences (L1)
// ---------------------------------------------------------------------------------------------

const detailString = (event: FeedEvent, key: string): string => {
  const value = event.detail[key];
  return typeof value === 'string' ? value : typeof value === 'number' ? formatNumber(value) : '';
};

const detailNumber = (event: FeedEvent, key: string): string => {
  const value = event.detail[key];
  return typeof value === 'number' ? formatNumber(value) : typeof value === 'string' ? value : '0';
};

/**
 * One typed event → one Hebrew sentence, as an array of parts.
 *
 * Parts, not a string, because §6.4 r4 forbids concatenating an LTR value into a translated
 * fragment at the string level: the address arrives as an already-isolated `<Machine>` element
 * and is dropped into the `{who}` slot. Gluing it in as text is what makes an owner copy
 * `.david@gmail.com` out of the UI.
 *
 * An unmapped type renders NOTHING rather than falling back to the raw type — a snake_case
 * English string in front of a Hebrew-first owner is worse than a missing row, and the server
 * already refuses to send types it has no mapping for.
 */
export function feedSentence(event: FeedEvent): ReactNode[] | null {
  // A mail that has not left is never described as sent.
  const state = event.detail?.['mailState'];
  const template = (state === 'waiting' ? hs.waiting[event.type] : state === 'failed' ? hs.failed[event.type] : undefined) ?? he.feed[event.type];
  if (!template) return null;
  const who = <Machine key="who" value={event.actorEmail} fallback={he.feedUnknownSender} />;
  const parts = he.interpolate(template, {
    who,
    fileName: detailString(event, 'fileName') || detailString(event, 'file_name'),
    subject: detailString(event, 'subject'),
    n: detailNumber(event, 'count') || detailNumber(event, 'recipients') || detailNumber(event, 'n'),
    days: detailNumber(event, 'ttlDays') || '7',
    delivered: detailNumber(event, 'delivered'),
    bounced: detailNumber(event, 'bounced'),
    complained: detailNumber(event, 'complained'),
  });
  return parts.map((part, index) => <Fragment key={index}>{part as ReactNode}</Fragment>);
}

const CATEGORY_ICON: Record<FeedEvent['category'], ReactNode> = {
  subscribe: <IconUsers size={20} />,
  broadcast: <IconMegaphone size={20} />,
  file: <IconFile size={20} />,
  blocked: <IconShield size={20} />,
};

// ---------------------------------------------------------------------------------------------
// Feed row (§4.5)
// ---------------------------------------------------------------------------------------------

export function FeedRow({ event, now }: { event: FeedEvent; now: Date }) {
  const [open, setOpen] = useState(false);
  const sentence = feedSentence(event);
  if (!sentence) return null;

  return (
    <li className={`feed-row feed-row--${event.category}`}>
      <span className="feed-row__icon">{CATEGORY_ICON[event.category]}</span>
      <div className="feed-row__main">
        <p className="feed-row__sentence">{sentence}</p>
        {event.sentMessages.length > 0 ? (
          <Disclosure
            open={open} onToggle={() => setOpen((v) => !v)}
            label={he.home.showSentMail} closeLabel={he.home.hideSentMail}
          >
            {event.sentMessages.map((message) => (
              <SentMessage key={message.auditId} auditId={message.auditId} />
            ))}
          </Disclosure>
        ) : null}
      </div>
      {/* Relative in the feed, absolute always available on hover (§6.3). */}
      <time className="feed-row__time num" dateTime={event.at} title={formatDateTime(event.at)}>
        {formatRelative(event.at, now)}
      </time>
    </li>
  );
}

export function DayHeader({ at, now }: { at: string; now: Date }) {
  // `position: sticky` in CSS; NOT uppercase (§1.3 — Hebrew has no uppercase and applying it to
  // a mixed string mangles only the Latin half).
  return <li className="feed-day">{formatDayHeader(at, now)}</li>;
}

/** Group a page of events into day sections. The API returns them newest-first already. */
export function FeedList({ events, now }: { events: FeedEvent[]; now: Date }) {
  const items: ReactNode[] = [];
  let currentDay: string | null = null;
  for (const event of events) {
    const day = formatDayHeader(event.at, now);
    if (day !== currentDay) {
      items.push(<DayHeader key={`day-${event.id}`} at={event.at} now={now} />);
      currentDay = day;
    }
    items.push(<FeedRow key={event.id} event={event} now={now} />);
  }
  return <ul className="feed">{items}</ul>;
}

// ---------------------------------------------------------------------------------------------
// The self-test narration (L2 — visual §4.13)
// ---------------------------------------------------------------------------------------------

/**
 * The highest-leverage screen in the design document, and the one with the strictest rule:
 *
 *   > Lines appear when the backend actually reports them. **No typewriter effect, no staged
 *   > pacing.** Faking the rhythm of a pipeline the owner is being asked to trust is the one
 *   > thing this screen must not do.
 *
 * So there is no animation state machine here at all. Every line comes from the API, the CSS
 * gives a new line a 160ms fade as it mounts, and if the pipeline stalls the narration stalls —
 * which is true and useful.
 *
 * Timestamps are `HH:MM:SS`: the seconds are the point (§4.13).
 */
export function SelfTestNarration({
  state, waitingSince, now,
}: { state: SelfTestState; waitingSince: Date | null; now: Date }) {
  const [openLine, setOpenLine] = useState<string | null>(null);
  const waitedMs = waitingSince ? now.getTime() - waitingSince.getTime() : 0;

  if (state.status === 'waiting') {
    return (
      <div className="narration">
        <p className="narration__waiting">
          {he.selfTest.waiting}
          {/* Three discs, opacity only. Under prefers-reduced-motion the CSS makes it a literal
              `…` and the sentence carries the state (§8 item 2). */}
          <span className="ellipsis" aria-hidden><i /><i /><i /></span>
        </p>
        {/* Appended after 90s, not replacing the waiting state (§4.13). */}
        {waitedMs > 90_000 ? <p className="narration__help">{he.selfTest.waitingHelp}</p> : null}
      </div>
    );
  }

  return (
    <div className="narration">
      <ol className="narration__lines">
        {state.lines.map((line, index) => {
          const state = line.detail['mailState'];
          const template = (state === 'waiting' ? hs.waiting[line.step] : state === 'failed' ? hs.failed[line.step] : undefined) ?? he.selfTest.steps[line.step];
          if (!template) return null;
          const intent = typeof line.detail['intent'] === 'string'
            ? (he.inbound.intents[line.detail['intent']] ?? line.detail['intent'])
            : '';
          const sentence = he.interpolate(template, {
            who: <Machine key="who" value={line.address} />,
            intent,
          });
          const key = `${line.at}-${line.step}-${index}`;
          const blocked = line.step === 'blocked' || line.step === 'rate_limited';
          return (
            <li key={key} className={`narration__line${blocked ? ' is-blocked' : ''}`}>
              <time className="narration__time num" dateTime={line.at}>{formatSeconds(line.at)}</time>
              <span className="narration__glyph">
                {blocked ? <IconAlert size={16} /> : <StepCheck />}
              </span>
              <span className="narration__sentence">
                {sentence.map((part, i) => <Fragment key={i}>{part as ReactNode}</Fragment>)}
                {line.sentMessageAuditId ? (
                  <Disclosure
                    open={openLine === key}
                    onToggle={() => setOpenLine((v) => (v === key ? null : key))}
                    label={he.home.showSentMail} closeLabel={he.home.hideSentMail}
                  >
                    <SentMessage auditId={line.sentMessageAuditId} />
                  </Disclosure>
                ) : null}
              </span>
            </li>
          );
        })}
        {state.status === 'running' ? (
          <li className="narration__line narration__line--pending">
            <span className="narration__time" />
            <span className="narration__glyph"><StepRing /></span>
            <span className="narration__sentence narration__guidance">{he.selfTest.nextStep}</span>
          </li>
        ) : null}
      </ol>
      {state.status === 'complete'
        ? <p className="narration__done"><StepCheck /> {he.selfTest.complete}</p> : null}
      {state.status === 'blocked'
        ? <p className="narration__help">{he.selfTest.blockedNote}</p> : null}
      {state.lines.length > 0
        ? <p className="narration__help">{he.selfTest.testRowNote}</p> : null}
    </div>
  );
}

// ---------------------------------------------------------------------------------------------
// The composer lint bar (AC-B4, visual §4.12)
// ---------------------------------------------------------------------------------------------

/** The one screen where the sender details are filled in. */
export const SENDER_DETAILS = '/settings/business';

export type LintItem = {
  id: string;
  severity: LintSeverity;
  what: string;
  why: string;
  fix: string;
  /** Where the fix is made, when that is another screen. */
  to?: string;
  /** L-15: the words left over from a ready design, each a way to its place in the editor. */
  samples?: string[];
};

/**
 * The server's finding (`rule`, `severity`, one Hebrew sentence) into the three-part shape the
 * bar renders (§4.12: "each item is a 3-line block — what · why · fix"). `filterLint.ts` joins
 * the three parts with ` · `; some rules (L-09) state only the "what". A finding with fewer than
 * three parts renders its later lines empty rather than repeating the first — an empty line is
 * not a misleading one.
 */
export function findingToLintItem(finding: LintFinding): LintItem {
  const own = he.lintWords(finding);
  const at = finding.rule === 'L-10' ? { to: SENDER_DETAILS }
    : finding.rule === 'L-15' && Array.isArray(finding.detail?.['samples']) ? { samples: finding.detail['samples'].map(String) } : {};
  if (own) return { id: finding.rule, severity: finding.severity, ...own, ...at };
  const parts = finding.message.split(' · ');
  return {
    id: finding.rule,
    severity: finding.severity,
    what: parts[0] ?? finding.message,
    why: parts[1] ?? '',
    fix: parts[2] ?? '',
    ...at,
  };
}

/** The forgotten sample words, each a button to the block it stands in. */
export function SampleLinks({ samples, onSample }: { samples: string[]; onSample: (words: string) => void }) {
  return (
    <span className="strip-actions" role="group" aria-label={he.composer.samplesGo}>
      {samples.map((s) => <button key={s} type="button" className="btn btn--secondary btn--sm" dir="auto" onClick={() => onSample(s)}>{s}</button>)}
    </span>
  );
}

/**
 * Two severities ask something of the owner (§4.12). The third, `info`, only says something: it is
 * listed last, never counted, and never asks for the acknowledgement.
 *
 * The bar is ALWAYS visible, including in the clean state: "a validation surface that appears
 * only on failure teaches the owner that its absence means 'not checked yet'".
 *
 * Blocking items always sort above warnings, and the panel opens scrolled to the first one.
 */
export function LintBar({
  items, acknowledged, onAcknowledge, note = null, onSample,
}: { items: LintItem[]; acknowledged: boolean; onAcknowledge: (next: boolean) => void;
  /** Said instead of "passed" while nothing has been checked yet. */ note?: string | null;
  /** Opens the block that has these words. */ onSample?: ((words: string) => void) | undefined }) {
  const [open, setOpen] = useState(false);
  const blocking = items.filter((i) => i.severity === 'block');
  const warnings = items.filter((i) => i.severity === 'warn');
  const sorted = [...blocking, ...warnings, ...items.filter((i) => i.severity === 'info')];

  return (
    <div className="lint-bar">
      <div className="lint-bar__summary">
        {blocking.length + warnings.length === 0 ? (
          note !== null ? <span>{note}</span> : <span className="lint-bar__clean"><IconCheck size={14} /> {he.composer.lintClean}</span>
        ) : (
          <>
            {blocking.length > 0 ? (
              <span className="lint-bar__blocking">
                <LintBlockGlyph />
                {plural(blocking.length, he.composer.lintBlocking)}
              </span>
            ) : null}
            {blocking.length > 0 && warnings.length > 0
              ? <span className="lint-bar__sep">·</span> : null}
            {warnings.length > 0 ? (
              <span className="lint-bar__warning">
                <LintWarnGlyph />
                {plural(warnings.length, he.composer.lintWarnings)}
              </span>
            ) : null}
          </>
        )}
      </div>
      {items.length > 0 ? (
        <Button variant="secondary" size="sm" onClick={() => setOpen((v) => !v)} aria-expanded={open}>
          {open ? he.composer.lintHide : he.composer.lintShow}
        </Button>
      ) : null}

      {open ? (
        <div className="lint-panel">
          <ul className="lint-panel__items">
            {sorted.map((item) => (
              <li key={item.id} className={`lint-item lint-item--${item.severity}`}>
                <p className="lint-item__what">
                  <span className="lint-item__glyph">
                    {item.severity === 'block' ? <LintBlockGlyph /> : item.severity === 'warn' ? <LintWarnGlyph /> : <IconCheck size={14} />}
                  </span>
                  <span className="lint-item__severity">
                    {he.composer.severity[item.severity]}
                  </span>
                  {' · '}{item.what}
                </p>
                <p className="lint-item__why">{item.why}</p>
                <p className="lint-item__fix">{item.to ? <ScreenLink to={item.to} instead={item.fix}>{item.fix}</ScreenLink> : item.fix}</p>
                {item.samples && onSample ? <SampleLinks samples={item.samples} onSample={onSample} /> : null}
              </li>
            ))}
          </ul>
        </div>
      ) : null}
      {warnings.length > 0 && blocking.length === 0 ? (
        // ONE checkbox for all warnings (§4.12), on screen whether or not they are open: the send waits for it.
        <div className="lint-panel__ack">
          <Checkbox label={he.composer.lintAck} checked={acknowledged} onChange={onAcknowledge} />
        </div>
      ) : null}
    </div>
  );
}

// ---------------------------------------------------------------------------------------------
// Progress (§4.17) — honest, determinate, never a spinner
// ---------------------------------------------------------------------------------------------

/**
 * F6's paced send. The bar is determinate and never animates ahead of the reported number; there
 * is no indeterminate state, because "a multi-day operation shown as a spinner is the exact
 * failure this product exists to avoid".
 *
 * When the completion estimate is unknown — it has no column and no scheduler yet — the second
 * line says the send is continuing rather than inventing a date.
 */
export function PacedProgress({
  sent, total, estimatedCompletionAt,
}: { sent: number; total: number; estimatedCompletionAt: string | null }) {
  const pct = total > 0 ? Math.min(100, Math.round((sent / total) * 100)) : 0;
  return (
    <div className="paced">
      <p className="paced__line">
        {he.interpolate(he.broadcasts.sendingProgress, {
          sent: formatNumber(sent), total: formatNumber(total),
        }).join('')}
      </p>
      <p className="paced__eta">
        {estimatedCompletionAt
          ? he.interpolate(he.broadcasts.sendingEta, {
            when: formatDateTime(estimatedCompletionAt),
          }).join('')
          : he.broadcasts.sendingNoEta}
      </p>
      <div
        className="paced__track" role="progressbar"
        aria-valuenow={sent} aria-valuemin={0} aria-valuemax={total}
      >
        {/* Fills from the inline-start, i.e. right → left in RTL (§3.4). No physical properties. */}
        <div className="paced__fill" style={{ inlineSize: `${pct}%` }} />
      </div>
    </div>
  );
}

/**
 * L9 — the 60-second cancel window. The single highest-value safety affordance in the product
 * for a ₪1,000-per-message regime.
 *
 * The countdown is a NUMBER, not a sweeping ring: a ring implies sub-second precision we do not
 * have and cannot be read at a glance in a panic (§4.17).
 */
export function CancelWindow({
  secondsLeft, totalSeconds, onCancel, busy,
}: { secondsLeft: number; totalSeconds: number; onCancel: () => void; busy?: boolean }) {
  const pct = Math.max(0, Math.min(100, Math.round((secondsLeft / totalSeconds) * 100)));
  return (
    <div className="cancel-window" role="status">
      <div className="cancel-window__text">
        <span className="cancel-window__count num">{formatNumber(secondsLeft)}</span>
        <span>{he.interpolate(he.broadcasts.cancelWindow, { n: formatNumber(secondsLeft) }).join('')}</span>
      </div>
      <div className="cancel-window__track"><div className="cancel-window__fill" style={{ inlineSize: `${pct}%` }} /></div>
      <Button variant="destructive" loading={busy ?? false} onClick={onCancel}>{he.broadcasts.cancelSend}</Button>
    </div>
  );
}

export type NarrationStep = {
  key: string;
  label: string;
  state: 'pending' | 'running' | 'done' | 'failed';
  note?: string;
  action?: ReactNode;
};

/**
 * The upload narration (§4.18). Partial success is rendered as a MIXED LIST — two green checks
 * and one warning triangle, with the warning's own sentence — never as a single red-or-green
 * summary, because two of the three steps involve third parties that can fail independently.
 */
export function StepNarration({ steps }: { steps: NarrationStep[] }) {
  return (
    <ol className="narration__lines">
      {steps.map((step) => (
        <li key={step.key} className={`narration__line narration__line--${step.state}`}>
          <span className="narration__time" />
          <span className="narration__glyph">
            {step.state === 'done' ? <StepCheck />
              : step.state === 'failed' ? <IconAlert size={16} />
                : step.state === 'running' ? <span className="spinner-arc" aria-hidden />
                  : <StepRing />}
          </span>
          <span className="narration__sentence">
            {step.label}
            {step.note ? <span className="narration__note">{step.note}</span> : null}
            {step.action ? <span className="narration__action">{step.action}</span> : null}
          </span>
        </li>
      ))}
    </ol>
  );
}

export { IconMail };
