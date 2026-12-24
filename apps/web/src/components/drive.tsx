/**
 * apps/web/src/components/drive.tsx — the customer-connected Google Drive tier's presentational
 * pieces (docs/design/18-drive-connection-ux.md, docs/design/17-drive-connection-architecture.md).
 *
 * Same convention as `components/quarantine.tsx`: kept prop-driven and fetch-free, so every piece
 * renders with `renderToStaticMarkup` in the test lane, and `pages/Settings.tsx` / `pages/Home.tsx`
 * / `pages/Files.tsx` / `pages/FileDetail.tsx` do the data fetching and wiring.
 *
 * THE THREE RULES THIS FILE EXISTS TO HONOUR (UX §0):
 *   1. connected / disconnected / dead is always a full sentence, never inferred from a missing
 *      control — every state below is a real sentence, not a blank area.
 *   2. the badge and every new surface here are gated on "has this tenant ever connected" by the
 *      CALLER (`Files.tsx`'s `driveEverConnected`), so a tenant who never opens this feature sees
 *      nothing new — this file renders what it's given and invents no default-on state.
 *   3. a dead connection degrades to the thing that already works (Swenlly's own Drive), stated as
 *      a fact — never a euphemism, per §3.3 note 1.
 */
import { useState, type ReactNode } from 'react';
import { Link } from 'react-router-dom';
import { Machine } from '../lib/bidi.tsx';
import { Button, CopyButton } from './primitives.tsx';
import { InfoStrip } from './status.tsx';
import { Disclosure } from './data.tsx';
import { IconDrive, IconDriveDisconnected } from './icons.tsx';
import { main as he } from '../i18n/index.ts';
import { formatDateTime, plural } from '../lib/format.ts';
import { ApiError, type DriveAccountStatus, type DriveAccountType, type DriveConnectOutcome } from '../lib/api.ts';

// ---------------------------------------------------------------------------------------------
// The Google sign-in button — Google's own required Hebrew label on a self-hosted, locally
// embedded asset (visual §15's task note: never fetched from Google, never a hand-drawn lookalike).
//
// The "G" logomark below is Google's own public four-colour brand mark, inlined as SVG (visual
// §10's house rule — no icon font, no CDN — applied to a THIRD-PARTY brand asset this time rather
// than one of our own icons). The button chrome (white ground, grey hairline, Google's own
// button-radius) is Google's branded-button spec, not this product's `--radius-*` scale — it is
// carved out of the house button system deliberately, with its own class, because Google's brand
// terms govern this control's shape, not our design system. **Live-credential item, same class as
// the consent-screen quote below:** verify the exact current colours/metrics against Google's
// branding kit before launch; this is a faithful best-effort reproduction, not a traced asset.
// ---------------------------------------------------------------------------------------------

function GoogleGLogo() {
  return (
    <svg width="18" height="18" viewBox="0 0 18 18" aria-hidden focusable="false">
      <path fill="#4285F4" d="M17.64 9.2c0-.637-.057-1.251-.164-1.84H9v3.481h4.844a4.14 4.14 0 0 1-1.796 2.716v2.259h2.908c1.702-1.567 2.684-3.875 2.684-6.615Z" />
      <path fill="#34A853" d="M9 18c2.43 0 4.467-.806 5.956-2.184l-2.908-2.259c-.806.54-1.837.86-3.048.86-2.344 0-4.328-1.584-5.036-3.711H.957v2.332A9 9 0 0 0 9 18Z" />
      <path fill="#FBBC05" d="M3.964 10.706A5.41 5.41 0 0 1 3.68 9c0-.593.102-1.17.284-1.706V4.962H.957A9 9 0 0 0 0 9c0 1.452.348 2.827.957 4.038l3.007-2.332Z" />
      <path fill="#EA4335" d="M9 3.58c1.321 0 2.508.454 3.44 1.345l2.582-2.58C13.463.891 11.426 0 9 0A9 9 0 0 0 .957 4.962L3.964 7.294C4.672 5.167 6.656 3.58 9 3.58Z" />
    </svg>
  );
}

export function GoogleSignInButton({
  onClick, busy,
}: { onClick: () => void; busy?: boolean }) {
  return (
    <button
      type="button"
      className={`google-signin-btn${busy ? ' is-loading' : ''}`}
      onClick={onClick}
      disabled={busy}
      aria-busy={busy || undefined}
    >
      <span className="google-signin-btn__icon">
        {busy ? <span className="btn__spinner" aria-hidden /> : <GoogleGLogo />}
      </span>
      {/* The exact required label — house style never rewords or translates it further. */}
      <span className="google-signin-btn__label">{he.drive.connectButtonLabel}</span>
    </button>
  );
}

// ---------------------------------------------------------------------------------------------
// The account-type honest note (§3.1) — one sentence, two framings, three placements. The
// CALLER decides which placement (disclosure vs permanent vs edge-banner); this component only
// ever renders the sentence itself, so the three placements cannot drift into three sentences.
// ---------------------------------------------------------------------------------------------

export function DriveAccountTypeNote({ variant }: { variant: DriveAccountType }) {
  return (
    <p className="drive-account-note">
      {variant === 'workspace' ? he.drive.accountTypeWorkspace : he.drive.accountTypePersonal}
    </p>
  );
}

/** §2's placement 1 — collapsed under the connect button, closed by default. */
export function DriveAccountTypeDisclosure() {
  const [open, setOpen] = useState(false);
  return (
    <Disclosure
      open={open} onToggle={() => setOpen((v) => !v)}
      label={he.drive.accountTypeDisclosureLabel} closeLabel={he.drive.accountTypeDisclosureClose}
    >
      <DriveAccountTypeNote variant="workspace" />
    </Disclosure>
  );
}

// ---------------------------------------------------------------------------------------------
// A tiny status tag, next to the section title — deliberately NOT `<StatusChip>`: that component
// is the closed, legally-meaningful consent vocabulary (§2.2/§4.3 of the copy deck's own header),
// and a connection state is a different vocabulary entirely. Word + shape + colour still applies.
// ---------------------------------------------------------------------------------------------

export function DriveStatusTag({ state }: { state: 'connected' | 'reconnect' }) {
  return (
    <span className={`drive-status-tag drive-status-tag--${state}`}>
      {state === 'connected'
        ? <svg width="10" height="10" viewBox="0 0 10 10" aria-hidden focusable="false">
          <circle cx="5" cy="5" r="4.2" fill="currentColor" />
        </svg>
        : <IconDriveDisconnected size={14} />}
      {state === 'connected' ? he.drive.statusConnected : he.drive.statusReconnectNeeded}
    </span>
  );
}

// ---------------------------------------------------------------------------------------------
// §2 — not connected
// ---------------------------------------------------------------------------------------------

export function DriveNotConnectedCard({ onConnect, busy }: { onConnect: () => void; busy: boolean }) {
  return (
    <div className="drive-card">
      <p>{he.drive.notConnectedIntro}</p>

      <div>
        <p className="drive-card__label">{he.drive.notConnectedBenefitsTitle}</p>
        <ul className="drive-benefit-list">
          <li>{he.drive.notConnectedBenefit1}</li>
          <li>{he.drive.notConnectedBenefit2}</li>
        </ul>
      </div>

      <div>
        <p>{he.drive.notConnectedScopeIntro}</p>
        {/* The consent-screen quote is a paraphrase, never presented as verbatim (§2 note 1) —
            the caveat renders every time this card does, not as a one-time dismissible aside. */}
        <blockquote className="drive-scope-quote">
          “{he.drive.notConnectedScopeQuote}”
          <span className="drive-scope-quote__caveat">{he.drive.notConnectedScopeCaveat}</span>
        </blockquote>
        <p>{he.drive.notConnectedScopeExplain}</p>
      </div>

      <p>{he.drive.notConnectedUnchanged}</p>
      <p className="field__help">{he.drive.notConnectedRedirectNote}</p>

      <div className="drive-connect-action">
        <GoogleSignInButton onClick={onConnect} busy={busy} />
      </div>

      <DriveAccountTypeDisclosure />
    </div>
  );
}

// ---------------------------------------------------------------------------------------------
// §3 — connected
// ---------------------------------------------------------------------------------------------

export function DriveConnectedCard({
  accountEmail, accountType, connectedAt, filesStillCentral, lastErrorCode, onDisconnect, onSwap,
}: {
  accountEmail: string | null;
  accountType: DriveAccountType | null;
  connectedAt: string | null;
  filesStillCentral: number;
  /**
   * QA3-01 gate, "smaller findings": `lastErrorCode` was fetched (architecture §1.2) but rendered
   * nowhere. `null` means no error on record (the ordinary `active` case, or a `degraded` row
   * whose code has not yet been set — see `db/repositories/storageAccounts.ts#markAccountDegraded`
   * for why the two are always written together in practice). Never rendered as the raw string —
   * `explainDriveError` below is the one place that maps it to a sentence.
   */
  lastErrorCode: string | null;
  onDisconnect: () => void;
  onSwap: () => void;
}) {
  return (
    <div className="drive-card">
      <div className="drive-connected-head">
        <span className="drive-connected-head__row">
          <IconDrive size={16} />
          <span>{he.drive.connectedTo}</span>
          {accountEmail
            ? <Machine value={accountEmail} />
            : <span className="muted">{he.drive.oauthPartialConsentConnected}</span>}
          {accountEmail
            ? <CopyButton value={accountEmail} label={he.shell.copy} toastMessage={he.shell.copied} />
            : null}
        </span>
        {connectedAt ? (
          <span className="drive-connected-head__date">
            {he.interpolate(he.drive.connectedAtLabel, { when: formatDateTime(connectedAt) }).join('')}
          </span>
        ) : null}
      </div>

      {/* §6.2's cosmetic-only degradation: functionally identical, missing only the email line. */}
      {!accountEmail ? <InfoStrip tone="info">{he.drive.oauthPartialConsent}</InfoStrip> : null}

      {/* QA3-01 gate: the account-level error, mapped to a sentence, never the raw code. Rendered
          here (not just the Home banner) so an owner who never sees Home still finds out from the
          one screen that owns this connection. */}
      {lastErrorCode ? (
        <InfoStrip tone="warn">
          <DriveErrorExplanation lastErrorCode={lastErrorCode} />
        </InfoStrip>
      ) : null}

      <p>{he.drive.connectedBody}</p>
      <p>{he.drive.quotaExplain}</p>

      <p className="drive-card__fact">
        {filesStillCentral > 0
          ? plural(filesStillCentral, he.drive.filesStillCentral)
          : he.drive.filesStillCentralNone}
      </p>

      {/* The account-type note's placement 2 — permanent, only for a Workspace account. A
          personal account's shorter fact-sentence is folded into `connectedBody` above already,
          per the UX doc's own §3 mockup, so nothing extra renders for `accountType === 'personal'`. */}
      {accountType === 'workspace' ? <DriveAccountTypeNote variant="workspace" /> : null}

      <div className="drive-connected-actions">
        <Button variant="secondary" onClick={onDisconnect}>{he.drive.disconnectAction}</Button>
        <Button variant="quiet" onClick={onSwap}>{he.drive.swapAction}</Button>
      </div>
    </div>
  );
}

// ---------------------------------------------------------------------------------------------
// §3.3 — reconnect needed (Settings)
// ---------------------------------------------------------------------------------------------

export function DriveReconnectCard({
  accountEmail, onReconnect, onFinalDisconnect,
}: { accountEmail: string | null; onReconnect: () => void; onFinalDisconnect: () => void }) {
  return (
    <div className="drive-card drive-card--reconnect">
      {/* The honest sentence, verbatim, never softened (§3.3 note 1). */}
      <p>
        {he.interpolate(he.drive.reconnectBody, {
          email: accountEmail ? <Machine key="e" value={accountEmail} /> : he.drive.oauthPartialConsentConnected,
        }).map((part, i) => <span key={i}>{part as ReactNode}</span>)}
      </p>
      <div className="drive-connected-actions">
        <Button variant="primary" onClick={onReconnect}>{he.drive.reconnectAction}</Button>
        <Button variant="quiet" onClick={onFinalDisconnect}>{he.drive.finalDisconnectAction}</Button>
      </div>
    </div>
  );
}

// ---------------------------------------------------------------------------------------------
// §3.3 point 4 — the Home action-strip card. A real card in the same visual family as
// `<ActionStripCard>` (`components/status.tsx`) but built here rather than there: its `kind` union
// is closed to `/api/home`'s own contract (`ActionStripCard['kind']`), which does not carry a
// drive value — see this file's own header and the handoff report's contract-gap note. This one is
// driven by `GET /api/integrations/drive` directly, fetched by `HomeScreen` alongside `/api/home`.
// ---------------------------------------------------------------------------------------------

export function DriveHomeReconnectCard() {
  return (
    <div className="action-card action-card--drive">
      <p className="action-card__text">{he.drive.homeReconnectText}</p>
      {/* A `<Link>` to Settings, same convention as every other action-strip card
          (`components/status.tsx`'s `CARD_TARGETS`) — the actual reconnect click lives on the
          Settings screen that already owns the connect flow, not duplicated here. */}
      <Link to="/settings/connections" className="btn btn--secondary btn--sm">{he.drive.homeReconnectAction}</Link>
    </div>
  );
}

// ---------------------------------------------------------------------------------------------
// QA3-01 gate ("smaller findings"): `status='degraded'` had NO Home card at all — `Home.tsx`'s
// `driveNeedsReconnect` checked only `revoked`/`retired`. A degraded connection is a DIFFERENT
// kind of state from a dead one (UX §3.3 vs §6.5): the account is still connected and Google may
// resume it on its own; the owner cannot fix it by clicking a `[חיבור מחדש]` button in this
// product at all — a full Drive is fixed at Google's own site, not here. So this card, unlike
// `DriveHomeReconnectCard` above, carries no action button — see `docs/design/18-…md` §6.5's own
// mockup, which is prose-only, "until Drive quota-checking reports space again".
// ---------------------------------------------------------------------------------------------

/**
 * The one place `lastErrorCode` (architecture §1.2, never rendered before this gate) becomes a
 * sentence. `share_quota_exceeded`/`storage_quota_exceeded`-shaped codes get UX §6.5's specific
 * "your Drive is full" copy; anything else (a transient 401/5xx, architecture §2.5's "not
 * definitive" row) gets an honest, cause-agnostic sentence — reusing the quota copy for a
 * non-quota cause would tell the owner to go delete files in a Drive that has plenty of room.
 * Exported so `Home.tsx`'s test can assert a raw code never reaches the screen.
 */
export type DriveErrorExplain = { body: string; help: string | null };

export function explainDriveError(lastErrorCode: string | null): DriveErrorExplain {
  // R16-13: EXACT matches, never `/quota/i` -- a substring match put every code containing
  // "quota" (e.g. `share_quota_exceeded`, a per-object sharing limit) behind the "your Drive is
  // full" copy, whose remedy (delete files) is wrong for it.
  switch (lastErrorCode) {
    case 'storage_quota_exceeded':
      return { body: he.drive.quotaExhaustedBody, help: he.drive.quotaExhaustedHelp };
    case 'share_quota_exceeded':
      return { body: he.drive.shareQuotaBody, help: null };
    case 'sharing_forbidden':
      return { body: he.drive.sharingForbiddenBody, help: he.drive.sharingForbiddenHelp };
    default:
      return { body: he.drive.errorCodeGeneric, help: null };
  }
}

function DriveErrorExplanation({ lastErrorCode }: { lastErrorCode: string | null }) {
  const explain = explainDriveError(lastErrorCode);
  return (
    <>
      <p className="action-card__text">{explain.body}</p>
      {explain.help ? <p className="action-card__text">{explain.help}</p> : null}
    </>
  );
}

/**
 * §6.5's persistent Home card for a `degraded` connection. `lastErrorCode` decides the copy
 * (`explainDriveError` above); a `degraded` row with no code yet set still renders the honest
 * generic sentence rather than nothing (L8: never a blank area for a real, ongoing condition).
 */
export function DriveHomeDegradedCard({ lastErrorCode }: { lastErrorCode: string | null }) {
  return (
    <div className="action-card action-card--drive">
      <div>
        <DriveErrorExplanation lastErrorCode={lastErrorCode} />
      </div>
    </div>
  );
}

/**
 * The pure predicate `Home.tsx` renders its action-strip card from — extracted (same reasoning as
 * `shouldShowDriveSourceBadge` above) because this EXACT condition was the QA gate's own finding:
 * the previous inline check tested `status === 'revoked' || status === 'retired'`, and `retired`
 * is provably unreachable (`GET /api/integrations/drive`'s `readStatus` defines
 * `connected: account !== null && account.status !== 'retired'`, so `connected && status ===
 * 'retired'` can never both hold) — dropped here rather than carried forward a second time.
 * `degraded` is a THIRD, distinct outcome (§6.5, not §3.3): still connected, no reconnect action
 * to offer, a different card entirely.
 *
 * R16-8 / QA4-01: keyed on `status` ALONE. The API's `connected` means "status is active" (Round 14
 * L1, `docs/32-api.md` §7a) and is `false` for both `degraded` and `revoked`, so a predicate that
 * also required `connected` could never render either card (the old tests passed on the
 * impossible pair `('degraded', true)`).
 */
export type DriveHomeCardKind = 'reconnect' | 'degraded' | null;

export function driveHomeCardKind(status: DriveAccountStatus | null): DriveHomeCardKind {
  if (status === 'revoked') return 'reconnect';
  if (status === 'degraded') return 'degraded';
  return null;
}

// ---------------------------------------------------------------------------------------------
// §3.2 / §3.3 / §6.6 — the three confirmation dialogs' BODY content (the `<Modal>` chrome itself
// is wired by `Settings.tsx`, matching how every other confirm dialog in this codebase is built).
// ---------------------------------------------------------------------------------------------

export function DriveDisconnectDialogBody({ variant }: { variant: 'disconnect' | 'final' }) {
  return (
    <>
      <p>{variant === 'disconnect' ? he.drive.disconnectBody1 : he.drive.finalDisconnectBody1}</p>
      <p>{variant === 'disconnect' ? he.drive.disconnectBody2 : he.drive.finalDisconnectBody2}</p>
    </>
  );
}

export function DriveSwapDialogBody({ accountEmail }: { accountEmail: string | null }) {
  return (
    <p>
      {he.interpolate(he.drive.swapBody, {
        email: accountEmail ? <Machine key="e" value={accountEmail} /> : he.drive.oauthPartialConsentConnected,
      }).map((part, i) => <span key={i}>{part as ReactNode}</span>)}
    </p>
  );
}

// ---------------------------------------------------------------------------------------------
// OAuth return (§6.1, §6.2, §6.3, §6.7) — the callback lands back on Settings, and one of these
// renders IN PLACE of the not-connected/connected card (it replaces nothing else on the screen,
// per §6.1's "Settings unchanged" note). `parseDriveConnectOutcome` reads the CONTRACT-GAP query
// parameter documented on `DriveConnectOutcome` in lib/api.ts.
// ---------------------------------------------------------------------------------------------

/** `null` when the URL carries no drive-connect result at all — the ordinary case. */
export function parseDriveConnectOutcome(search: URLSearchParams): DriveConnectOutcome | null {
  const raw = search.get('drive');
  const known: DriveConnectOutcome[] = [
    'connected', 'denied', 'scope_refused', 'partial_consent', 'admin_blocked',
    'already_connected', 'error',
  ];
  return known.includes(raw as DriveConnectOutcome) ? (raw as DriveConnectOutcome) : null;
}

export function DriveOAuthReturnNotice({
  outcome, onRetry,
}: { outcome: Exclude<DriveConnectOutcome, 'connected' | 'partial_consent'>; onRetry: () => void }) {
  if (outcome === 'admin_blocked') {
    return (
      <div className="drive-card">
        <p>{he.drive.adminBlockedTitle}</p>
        <p>{he.drive.adminBlockedAsk}</p>
        <DriveAdminPasteBlock />
      </div>
    );
  }
  const text = outcome === 'denied' ? he.drive.oauthDenied
    : outcome === 'scope_refused' ? he.drive.oauthScopeRefused
      : outcome === 'already_connected' ? he.drive.oauthAlreadyConnectedElsewhere
        : he.drive.oauthError;
  return (
    <InfoStrip tone={outcome === 'denied' ? 'info' : 'warn'}>
      <span className="drive-oauth-notice">
        {text}
        <Button variant="text" size="sm" onClick={onRetry}>{he.drive.oauthRetry}</Button>
      </span>
    </InfoStrip>
  );
}

/** §6.3 — popup/redirect blocked. Kept separate from the notice above: it fires from the
 *  connect-click's OWN failure path (a thrown `location.assign`, or the connect POST failing to
 *  return an authorize URL at all), never from a query parameter, because a blocked navigation
 *  never reaches Google, let alone comes back from it. */
export function DriveBlockedNotice({ onRetry }: { onRetry: () => void }) {
  return (
    <InfoStrip tone="warn">
      <span className="drive-oauth-notice">
        <span>
          {he.drive.oauthBlocked} {he.drive.oauthBlockedHelp}
        </span>
        <Button variant="text" size="sm" onClick={onRetry}>{he.drive.oauthBlockedRetry}</Button>
      </span>
    </InfoStrip>
  );
}

// ---------------------------------------------------------------------------------------------
// §6.7 — the IT-admin paste block. Same `.paste-block` family as `evidence.tsx`'s two-button
// block, but its own component: the audience here is an IT admin, possibly not Hebrew-first at
// all (§7 note 3), and every machine value inside it is `.ltr-machine`-isolated on its own line so
// it copy-pastes cleanly into an English admin console with no stray RLM riding along.
// ---------------------------------------------------------------------------------------------

export function buildAdminPasteText(): string {
  const d = he.drive;
  return [
    d.adminBlockCardTitle,
    '',
    `${d.adminBlockAppNameLabel} ${d.adminBlockAppName}`,
    `${d.adminBlockScopeLabel} ${d.adminBlockScope}`,
    `${d.adminBlockPathLabel} ${d.adminBlockPath}`,
  ].join('\n');
}

export function DriveAdminPasteBlock() {
  const d = he.drive;
  return (
    <div className="drive-admin-block-wrap">
      <div className="row-actions">
        <CopyButton value={buildAdminPasteText()} label={d.adminBlockCopy} toastMessage={he.shell.blockCopied} />
      </div>
      <div className="paste-block drive-admin-block">
        <strong>{d.adminBlockCardTitle}</strong>
        {'\n\n'}
        {d.adminBlockAppNameLabel} <span className="ltr-machine">{d.adminBlockAppName}</span>
        {'\n'}
        {d.adminBlockScopeLabel} <span className="ltr-machine">{d.adminBlockScope}</span>
        {'\n'}
        {d.adminBlockPathLabel} <span className="ltr-machine">{d.adminBlockPath}</span>
      </div>
    </div>
  );
}

// ---------------------------------------------------------------------------------------------
// §4.1 — the Files/FileDetail drive-source badge. Deliberately NOT `<StatusChip>` (same reasoning
// as `DriveStatusTag` above, restated because this is the component the UX doc names by name):
// this carries no legal or consent weight, so it must not borrow that component's visual
// authority. Two values, closed set — a third value never renders, per the UX doc's own rule.
// ---------------------------------------------------------------------------------------------

/**
 * The badge-gating rule, as one pure function so it has a regression test on its own — UX §9's
 * own handoff note to QA: "the rule most likely to be 'cleaned up' away by a future contributor
 * who doesn't know why it's there." `undefined`/`false`/absent all mean "never show it"; only a
 * literal `true` does.
 */
export function shouldShowDriveSourceBadge(driveEverConnected: boolean | undefined): boolean {
  return driveEverConnected === true;
}

export function DriveSourceBadge({ source }: { source: 'customer_drive' | 'central' }) {
  return (
    <span className="drive-badge">
      <IconDrive size={12} />
      {source === 'customer_drive' ? he.drive.badgeCustomer : he.drive.badgeCentral}
    </span>
  );
}

// ---------------------------------------------------------------------------------------------
// Errors (§5.2 pattern) — pure mappers, same convention as `quarantine.tsx`'s
// `describeReleaseError`: a code this map does not recognise still gets a real sentence.
// ---------------------------------------------------------------------------------------------

export function describeDriveConnectError(err: unknown): string {
  if (err instanceof ApiError && err.isOffline) return he.errors.offline;
  return he.drive.connectFailed;
}

export function describeDriveDisconnectError(err: unknown): string {
  if (err instanceof ApiError && err.isOffline) return he.errors.offline;
  return he.drive.disconnectFailed;
}
