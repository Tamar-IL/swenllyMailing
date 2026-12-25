/**
 * apps/web/src/components/status.tsx — the consent vocabulary, the stat tiles, the heartbeat and
 * the action strip. Visual §4.3, §4.4, §4.14, §4.16.
 *
 * THE RULE THIS FILE EXISTS FOR (visual §0 consequence 2, §2.4):
 *
 *   > **Nothing means anything by colour alone.** Every status is **word + shape + colour**, in
 *   > that order of importance. Remove the colour and the screen still works. That is the test.
 *
 * `StatusChip` therefore takes a status KEY and renders all three from a closed table. There is
 * no `color` prop, no icon-only variant, no abbreviation and no tooltip-only state, at any
 * breakpoint — flows §2.2 says "the frontend must not invent variants", and the reason is that
 * several of these statuses are legally meaningful and some owners will print the screen in
 * greyscale.
 */
import type { ReactNode } from 'react';
import { Link } from 'react-router-dom';
import { HeartbeatDisc, IconChevron, StatusGlyph, type StatusGlyphKind } from './icons.tsx';
import { Button } from './primitives.tsx';
import { main as he } from '../i18n/index.ts';
import { account as accountWords_ } from '../i18n/index.ts';
const { cards: accountCards } = accountWords_;
import { writing as hw } from '../i18n/index.ts';
import { firstHour } from '../i18n/index.ts';
import { ScreenLink } from './refused.tsx';
import { useAccess, type Access } from '../lib/access.ts';
import { useIsOwner } from '../lib/hooks.tsx';
import { formatDateTime, formatNumber, formatRelative, plural } from '../lib/format.ts';
import type { ActionStripCard as Card, Heartbeat as HeartbeatData } from '../lib/api.ts';

// ---------------------------------------------------------------------------------------------
// Status chip (§4.3)
// ---------------------------------------------------------------------------------------------

export function StatusChip({ status, title, notInvited = false }: { status: StatusGlyphKind; title?: string; notInvited?: boolean }) {
  // Nobody has asked this person anything yet, so they are not "waiting for confirmation".
  const entry = status === 'PENDING' && notInvited ? { word: firstHour.pace.chip, meaning: firstHour.pace.chipMeaning } : he.status[status];
  return (
    <span className={`chip chip--${status.toLowerCase()}`} title={title ?? entry.meaning}>
      <StatusGlyph kind={status} />
      {/* The Hebrew word is NEVER omitted. If the column is too narrow, the column is wrong. */}
      <span className="chip__word">{entry.word}</span>
    </span>
  );
}

/**
 * A different component from `StatusChip`, deliberately (§4.3): the consent-mode chip is a
 * SETTING, not a STATE, so it is neutral, it carries a trailing chevron, and it links. Making it
 * look like a status chip would put a setting into the legal-status vocabulary.
 */
export function ConsentModeChip({ mode }: { mode: 'double_opt_in' | 'single_opt_in' }) {
  const label = mode === 'double_opt_in'
    ? `${he.consentMode.double} ${he.consentMode.recommended}`
    : he.consentMode.single;
  const words = he.interpolate(he.consentMode.chip, { mode: label }).join('');
  // Only the owner can change it; the others see which it is.
  if (!useIsOwner()) return <span className="chip-setting">{words}</span>;
  return (
    <Link to="/settings/signup" className="chip-setting">
      {words}
      <IconChevron size={14} className="icon-mirror" />
    </Link>
  );
}

// ---------------------------------------------------------------------------------------------
// Stat tile (§4.4)
// ---------------------------------------------------------------------------------------------

export type StatTileProps = {
  value: number;
  label: string;
  /**
   * REQUIRED, and enforced at runtime below. §4.4: "A tile without one must fail to render in
   * dev (throw)", because the `ממתינים לאישור` subtitle is doing legal work (AC-S4) and a future
   * contributor will otherwise tidy the tiles into bare metrics.
   */
  meaning: string;
  /** The list behind the number; `null` for somebody who may see the number and not the list. */
  to: string | null;
};

export function StatTile({ value, label, meaning, to }: StatTileProps) {
  if (!meaning || meaning.trim() === '') {
    throw new Error(
      `StatTile "${label}" has no meaning line. A bare metric is not permitted (visual §4.4): `
      + 'the sub-line is what makes the number mean something to a non-technical owner.');
  }
  const body = (
    <>
      {/* Numbers NEVER animate from zero (§8): a count-up displays values that are false. */}
      <span className="tile__value num">{formatNumber(value)}</span>
      <span className="tile__label">{label}</span>
      <span className="tile__meaning">{meaning}</span>
    </>
  );
  return to === null ? <div className="tile tile--static">{body}</div> : <Link to={to} className="tile">{body}</Link>;
}

// ---------------------------------------------------------------------------------------------
// Heartbeat (L7 — §4.14)
// ---------------------------------------------------------------------------------------------

export function Heartbeat({ data, now }: { data: HeartbeatData | null; now: Date }) {
  if (!data) return null;
  const when = data.lastInboundAt ? hw.heartbeat.last(formatRelative(data.lastInboundAt, now)) : null;

  return (
    <span className={`heartbeat heartbeat--${data.state}`}>
      <HeartbeatDisc state={data.state} />
      <span className="heartbeat__text">
        {/* What is known is when mail last reached us. A quiet hour is not a failure, and is not called one. */}
        {when === null ? hw.heartbeat.nothingYet : (
          <>
            {data.state === 'listening' ? <span className="heartbeat__lead">{`${he.heartbeat.listening} · `}</span> : null}
            {/* Relative in the header, absolute always available (§6.3). */}
            <span title={formatDateTime(data.lastInboundAt!)}>{when}</span>
          </>
        )}
      </span>
    </span>
  );
}

// ---------------------------------------------------------------------------------------------
// Action strip (§2.1B, visual §4.16)
// ---------------------------------------------------------------------------------------------

const CARD_TARGETS: Record<Card['kind'], string> = {
  sending_stopped: '/subscribers?status=BOUNCED',
  broadcast_paused: '/broadcasts?tab=outbox',
  quarantine: '/inbound?tab=quarantine',
  approvals: '/inbound?tab=approvals',
  bounces: '/subscribers?status=BOUNCED',
  broadcast_failed: '/broadcasts',
  rate_limited: '/inbound?tab=all',
  files_waiting: '/files',
  drafts_ready: '/broadcasts?tab=drafts',
  drafts_returned: '/broadcasts?tab=drafts',
};

const cardWords = { ...he.actionStrip, ...accountCards, ...firstHour.handover.cards };
const wordsOf = (card: Card) => cardWords[card.cause === 'complaint' ? 'sending_stopped_complaint' : card.kind];
export const cardText = (card: Card): string => {
  const words = wordsOf(card);
  return he.interpolate(card.count === 1 ? words.textOne : words.text, { n: formatNumber(card.count), subject: card.subject ?? '' }).join('');
};
/** Where the alert leads. The list of mailings is for whoever writes them; anybody else goes to what they do have. */
export const cardTarget = (card: Card, may: Pick<Access, 'campaigns' | 'reports'> = { campaigns: true, reports: true }): string => {
  const to = targetOf(card);
  return may.campaigns || !/^\/broadcasts(\?|$)/.test(to) ? to : may.reports ? '/reports' : card.broadcastId ? `/broadcasts/${card.broadcastId}` : '/automations';
};
const targetOf = (card: Card): string => {
  // A draft called ready opens straight into the owner's review.
  if (card.count === 1 && card.broadcastId && (card.kind === 'drafts_ready' || card.kind === 'drafts_returned')) return `/broadcasts/new?draft=${card.broadcastId}${card.kind === 'drafts_ready' ? '&review=1' : ''}`;
  // One message has a screen of its own; several stopped ones are a list.
  const one = card.kind === 'broadcast_failed' || (card.kind === 'broadcast_paused' && card.count === 1);
  if (card.cause === 'complaint') return '/subscribers';
  return one && card.broadcastId ? `/broadcasts/${card.broadcastId}` : CARD_TARGETS[card.kind];
};

export function ActionStripCard({ card }: { card: Card }) {
  const may = useAccess();
  return (
    // One sentence, one action. A second action means it should have been two cards (§4.16).
    <div className={`action-card action-card--${card.severity}`}>
      <p className="action-card__text">{cardText(card)}</p>
      <ScreenLink to={cardTarget(card, may)} className="btn btn--secondary btn--sm">{wordsOf(card).action}</ScreenLink>
    </div>
  );
}

// ---------------------------------------------------------------------------------------------
// Section scaffolding — used by every screen, so the spacing rhythm is in one place (§3.1)
// ---------------------------------------------------------------------------------------------

export function Section({
  title, action, description, children, id,
}: { title?: string; action?: ReactNode; description?: ReactNode; children: ReactNode; id?: string }) {
  return (
    <section className="section" id={id}>
      {title || action ? (
        <div className="section__head">
          {title ? <h2 className="section__title">{title}</h2> : <span />}
          {action ? <div className="section__action">{action}</div> : null}
        </div>
      ) : null}
      {description ? <p className="section__description">{description}</p> : null}
      {children}
    </section>
  );
}

export function ScreenHeader({
  title, chip, actions,
}: { title: string; chip?: ReactNode; actions?: ReactNode }) {
  return (
    <div className="screen-head">
      <div className="screen-head__titles">
        <h1 className="screen-head__title">{title}</h1>
        {chip}
      </div>
      {actions ? <div className="screen-head__actions">{actions}</div> : null}
    </div>
  );
}

/**
 * An informational strip: the quarantine explainer, the "no opens/clicks" note, the ADV3 file
 * explainer. `--c-info`, never a warning colour — these say "here is how it works", not
 * "something is wrong".
 */
export function InfoStrip({ children, tone = 'info' }: { children: ReactNode; tone?: 'info' | 'warn' }) {
  return <div className={`info-strip info-strip--${tone}`}>{children}</div>;
}

/** A count for a tab label, using Hebrew number agreement rather than `n + " נרשמים"` (§6.3). */
export const countLabel = (n: number, forms: { one: string; two: string; many: string }): string =>
  plural(n, forms);

export { Button };
