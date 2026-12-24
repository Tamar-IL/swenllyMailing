/**
 * apps/web/src/components/quarantine.tsx — the release/dismiss confirmation content, the row
 * disposition line, and the bring-up diagnostics panel that `pages/Inbound.tsx` wires to state
 * and to the API. Kept presentational and prop-driven (no `fetch` inside this file) so every
 * piece here renders with `renderToStaticMarkup` in the test lane, matching this codebase's
 * existing convention (`components/narration.tsx`'s `LintBar`/`CancelWindow`,
 * `pages/Composer.tsx`'s exported `buildComposerFileBlock`) — a screen that fetches is not
 * rendered directly in a test; the pure pieces it is built from are.
 *
 * THE PRODUCT DECISION THIS FILE IMPLEMENTS (Round 11 RT3-03,
 * `docs/design/13-orchestrator-decisions.md`): release is an AUDITED OPERATOR OVERRIDE, not the
 * cheap "trust this address" toggle `docs/design/11-ux-flows.md` §2.8 forbids. Every surface here
 * says so in words — `ReleaseExplainer`'s two lists, `QuarantineDispositionNote`'s "recorded"
 * framing — never a bare "released" with no trace of what that means.
 */
import { Machine } from '../lib/bidi.tsx';
import { LintBlockGlyph } from './icons.tsx';
import { Checkbox, TextField } from './primitives.tsx';
import { InfoStrip } from './status.tsx';
import { main as he } from '../i18n/index.ts';
import { formatNumber } from '../lib/format.ts';
import { ApiError, type QuarantineDiagnostics } from '../lib/api.ts';

// ---------------------------------------------------------------------------------------------
// The release confirmation content — what it does, what it does NOT override (docs/32-api.md §8)
// ---------------------------------------------------------------------------------------------

export function ReleaseExplainer() {
  const d = he.inbound;
  return (
    <div className="release-explainer">
      <div>
        <h4 className="release-explainer__title">{d.releaseWhatTitle}</h4>
        <p>{d.releaseWhat}</p>
      </div>
      <div>
        <h4 className="release-explainer__title">{d.releaseWhatNotTitle}</h4>
        <ul className="release-explainer__list">
          {d.releaseWhatNotItems.map((item) => <li key={item}>{item}</li>)}
        </ul>
      </div>
    </div>
  );
}

// ---------------------------------------------------------------------------------------------
// Errors (§5.2) — pure mappers, so the §5 pattern ("cause, blast radius, remedy") is testable
// without a fetch mock. A code this map does not recognise still gets a real, non-silent sentence
// (the generic §5.2 form) rather than disappearing.
// ---------------------------------------------------------------------------------------------

export function describeReleaseError(err: unknown): string {
  const d = he.inbound;
  if (err instanceof ApiError) {
    if (err.isOffline) return he.errors.offline;
    if (err.isNotFound) return d.releaseNotFound;
    if (err.code === 'body_purged') return d.releaseBodyPurged;
    if (err.code === 'already_dismissed') return d.releaseAlreadyDismissed;
    if (err.code === 'address_no_longer_resolves') return d.releaseAddressNoLongerResolves;
  }
  return d.releaseGenericError;
}

export function describeDismissError(err: unknown): string {
  const d = he.inbound;
  if (err instanceof ApiError) {
    if (err.isOffline) return he.errors.offline;
    if (err.isNotFound) return d.dismissNotFound;
    if (err.code === 'already_released') return d.dismissAlreadyReleased;
  }
  return d.dismissGenericError;
}

export function describeBulkReleaseError(err: unknown): string {
  if (err instanceof ApiError) {
    if (err.isOffline) return he.errors.offline;
    // RT4-01 rule 3 (fix round 7A): the precondition, in the operator's own words — not the
    // generic "try again" the un-mapped 409 would otherwise fall through to.
    if (err.code === 'bulk_requires_verified_authresults') return he.inbound.bulkReleaseRequiresVerified;
  }
  return he.inbound.bulkReleaseFailed;
}

// ---------------------------------------------------------------------------------------------
// The row's own disposition — "the resulting event" (frontend brief item 1). `pages/Inbound.tsx`'s
// `resolveDisposition` sources this from the SERVER row (`releasedAt`/`dismissedAt`/`releasedBy`/
// `releaseOutcome`, release-UI gap list item 1) once it has an answer, falling back to this
// session's own local record only for the instant before a refetch lands.
// ---------------------------------------------------------------------------------------------

export function QuarantineDispositionNote({
  kind, when, detailWord, actor,
}: {
  kind: 'released' | 'dismissed'; when: string; detailWord?: string | undefined;
  /** The resolved actor label (gap list item 2) — "אתם", a real name, or omitted entirely when
   *  neither is known yet, in which case "אתם" is still the safest default for a LOCAL-only
   *  disposition (this session is the only one that could have produced it). */
  actor?: string | undefined;
}) {
  const d = he.inbound;
  const actorLabel = actor ?? he.subscriberDetail.releasedByYou;
  const text = kind === 'released'
    ? he.interpolate(d.releaseDisposition, {
      actor: actorLabel, when, detail: detailWord ?? '—',
    }).join('')
    : he.interpolate(d.dismissDisposition, {
      actor: actorLabel, when,
    }).join('');
  return <p className={`quarantine-disposition quarantine-disposition--${kind}`}>{text}</p>;
}

// ---------------------------------------------------------------------------------------------
// Bulk release — the FIRST step's form, the SECOND confirmation's review step, and the result
// summary. Presentational and prop-driven throughout, same reason as the rest of this file.
// ---------------------------------------------------------------------------------------------

/** Step one: the filter (window + optional domain), the same what/what-not explainer as a
 * single release, the 200-row cap stated plainly, and the acknowledgement that gates step two.
 *
 * RT4-01 rule 3 (fix round 7A): `authresultsVerified` states the server-side precondition up
 * front — the button that would otherwise "continue" past this step is what actually gates on
 * it (`pages/Inbound.tsx`) — so an operator sees WHY before trying, not only after a 409. */
export function BulkReleaseForm({
  windowHours, onWindowHoursChange, senderDomain, onSenderDomainChange, acknowledged, onAcknowledge,
  authresultsVerified,
}: {
  windowHours: number; onWindowHoursChange: (n: number) => void;
  senderDomain: string; onSenderDomainChange: (v: string) => void;
  acknowledged: boolean; onAcknowledge: (next: boolean) => void;
  authresultsVerified: boolean;
}) {
  const d = he.inbound;
  return (
    <div className="bulk-form">
      {authresultsVerified ? null : (
        <InfoStrip tone="warn">{d.bulkReleaseRequiresVerified}</InfoStrip>
      )}
      <p>{d.bulkReleaseIntro}</p>
      <ReleaseExplainer />
      <TextField
        label={d.bulkReleaseWindowLabel} type="number" min={1} max={720} dir="ltr"
        value={windowHours}
        onChange={(e) => {
          const n = Number(e.currentTarget.value);
          if (Number.isInteger(n) && n >= 1 && n <= 720) onWindowHoursChange(n);
        }}
      />
      <TextField
        label={d.bulkReleaseDomainLabel} help={d.bulkReleaseDomainHelp} dir="ltr"
        value={senderDomain}
        onChange={(e) => onSenderDomainChange(e.currentTarget.value)}
      />
      {/* The 200-row cap, stated in plain text — never left implicit. */}
      <p className="footnote">{d.bulkReleaseCap}</p>
      <Checkbox label={d.bulkReleaseAck} checked={acknowledged} onChange={onAcknowledge} />
    </div>
  );
}

export function BulkReleaseReview({
  windowHours, senderDomain,
}: { windowHours: number; senderDomain: string }) {
  const d = he.inbound;
  return (
    <dl className="pairs">
      <div className="pairs__row">
        <dt className="pairs__label">{d.bulkReleaseReviewWindow}</dt>
        <dd className="pairs__value">
          {he.interpolate(d.bulkReleaseReviewWindowValue, { n: formatNumber(windowHours) }).join('')}
        </dd>
      </div>
      <div className="pairs__row">
        <dt className="pairs__label">{d.bulkReleaseReviewDomain}</dt>
        <dd className="pairs__value">
          {senderDomain.trim() === '' ? d.bulkReleaseReviewDomainAll : <Machine value={senderDomain} />}
        </dd>
      </div>
      <div className="pairs__row">
        <dt className="pairs__label">{d.bulkReleaseReviewCap}</dt>
        <dd className="pairs__value">{d.bulkReleaseCap}</dd>
      </div>
    </dl>
  );
}

export type BulkReleaseResultLike = {
  eligible: number;
  rows: { quarantineId: string; outcome: { kind: string } }[];
  capped: boolean;
};

export function BulkReleaseResultView({ result }: { result: BulkReleaseResultLike }) {
  const d = he.inbound;
  const releasedCount = result.rows.filter((r) => r.outcome.kind === 'released').length;
  return (
    <div className="bulk-result">
      {result.rows.length === 0 ? (
        <p>{d.bulkReleaseNoneEligible}</p>
      ) : (
        <p>
          {he.interpolate(d.bulkReleaseSummary, {
            released: formatNumber(releasedCount), attempted: formatNumber(result.rows.length),
          }).join('')}
        </p>
      )}
      {result.capped ? <p className="bulk-result__capped">{d.bulkReleaseMoreEligible}</p> : null}
      {result.rows.length > 0 ? (
        <ul className="bulk-result__rows">
          {result.rows.map((row) => (
            <li key={row.quarantineId}>
              <Machine value={row.quarantineId} truncate />
              {' — '}
              {(d.bulkOutcomeWords as Record<string, string>)[row.outcome.kind] ?? row.outcome.kind}
            </li>
          ))}
        </ul>
      ) : null}
    </div>
  );
}

// ---------------------------------------------------------------------------------------------
// The bring-up diagnostic (S-3 item 1 / RT3-01 / N-2) — docs/30-runbook.md §2 step 4.
// ---------------------------------------------------------------------------------------------

export function DiagnosticsPanel({ data }: { data: QuarantineDiagnostics }) {
  const d = he.inbound;
  // The N-2 alarm: any PROVIDER-FIELD id that has never once been accompanied by a corroborating
  // header. `provider_header` rows are vacuously fine (headerCorroborated is meaningless there).
  const alarmedIds = data.observedAuthservIds.filter(
    (row) => row.source === 'provider_field' && !row.headerCorroborated);
  const anyMatchesConfigured = data.observedAuthservIds.some(
    (row) => row.authservId === data.configuredAuthservId);

  return (
    <div className="diagnostics">
      <p className="diagnostics__configured">
        {d.diagnosticsConfiguredLabel}
        {': '}
        <Machine value={data.configuredAuthservId} />
      </p>

      {alarmedIds.length > 0 ? (
        <div className="diagnostics-alarm" role="alert">
          <LintBlockGlyph size={16} />
          <div>
            <p className="diagnostics-alarm__title">{d.diagnosticsAlarmTitle}</p>
            <p className="diagnostics-alarm__body">{d.diagnosticsAlarm}</p>
          </div>
        </div>
      ) : null}

      {data.observedAuthservIds.length > 0 && !anyMatchesConfigured ? (
        <p className="diagnostics__warning">{d.diagnosticsConfiguredMismatch}</p>
      ) : null}

      {/* Two sections, deliberately separated both SEMANTICALLY (distinct <section>s, distinct
          headings naming "מהימנים"/"לא מהימנים" in words — not colour alone) and VISUALLY (the
          untrusted section carries its own border and background). */}
      <section className="diagnostics__section diagnostics__section--trusted">
        <h4>{d.diagnosticsTrustedTitle}</h4>
        <p className="diagnostics__section-note">{d.diagnosticsTrustedNote}</p>
        {data.observedAuthservIds.length === 0 ? (
          <p className="muted">{d.diagnosticsTrustedEmpty}</p>
        ) : (
          <ul className="diagnostics__list">
            {data.observedAuthservIds.map((row) => (
              <li key={`${row.source}:${row.authservId}`} className="diagnostics__row">
                <span className="diagnostics__row-id">
                  <Machine value={row.authservId} />
                  {' '}
                  {row.authservId === data.configuredAuthservId ? d.diagnosticsMatches : d.diagnosticsDiffers}
                </span>
                <span className="diagnostics__meta">
                  {d.diagnosticsSourceWords[row.source] ?? row.source}
                  {' · '}
                  {formatNumber(row.messageCount)} {d.diagnosticsMessageCount}
                  {' · '}
                  {formatNumber(row.distinctSenderDomains)} {d.diagnosticsDomainCount}
                  {row.source === 'provider_field' ? (
                    <>
                      {' · '}
                      {row.headerCorroborated ? d.diagnosticsCorroborated : d.diagnosticsNotCorroborated}
                    </>
                  ) : null}
                </span>
              </li>
            ))}
          </ul>
        )}
      </section>

      <section className="diagnostics__section diagnostics__section--untrusted">
        <h4>{d.diagnosticsUntrustedTitle}</h4>
        <p className="diagnostics__section-note">{d.diagnosticsUntrustedNote}</p>
        {data.claimedBySendersUntrusted.length === 0 ? (
          <p className="muted">{d.diagnosticsUntrustedEmpty}</p>
        ) : (
          <ul className="diagnostics__list">
            {data.claimedBySendersUntrusted.map((row) => (
              <li key={row.authservId} className="diagnostics__row">
                <Machine value={row.authservId} />
                <span className="diagnostics__meta">
                  {formatNumber(row.messageCount)} {d.diagnosticsMessageCount}
                  {' · '}
                  {formatNumber(row.distinctSenderDomains)} {d.diagnosticsDomainCount}
                </span>
              </li>
            ))}
          </ul>
        )}
      </section>

      <section className="diagnostics__section">
        <h4>{d.diagnosticsCountsTitle}</h4>
        <ul className="diagnostics__counts">
          {Object.entries(data.counts).map(([key, n]) => (
            <li key={key}>
              {d.diagnosticsWouldHaveBeen[key] ?? key}
              {': '}
              {formatNumber(n)}
            </li>
          ))}
        </ul>
        <p className="diagnostics__total">
          {d.diagnosticsTotal}
          {': '}
          {formatNumber(data.total)}
        </p>
      </section>
    </div>
  );
}
