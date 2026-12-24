/**
 * apps/web/src/components/evidence.tsx — the three surfaces the visual system says are worth
 * spending design energy on (§0): the consent certificate, the two-button block, and the
 * verbatim echo. Plus the mail preview, which is the composer's version of the same idea.
 *
 * What they have in common is that each one is a claim about what happened, shown to somebody
 * who may not believe us. So each is rendered as literally as possible: raw text quoted
 * verbatim, addresses printed in full, nothing summarised, nothing styled into a button.
 */
import { useState } from 'react';
import { Machine, Prominent, UserText, Verbatim } from '../lib/bidi.tsx';
import { CopyButton, Button, Loading, ErrorState } from './primitives.tsx';
import { PairGrid, Pair } from './data.tsx';
import { IconCheck, IconPrinter, IconQuestion, IconShield, IconX } from './icons.tsx';
import { main as he } from '../i18n/index.ts';
import { forms as formsWords_ } from '../i18n/index.ts';
const { certificate: hf } = formsWords_;
import { writing as hw } from '../i18n/index.ts';
import type { FieldList } from '../lib/people.ts';
import { fieldKey, namesReader, sampleText } from '../lib/design.ts';
import { formatBytes, formatDate, formatDateTime, formatEvidence } from '../lib/format.ts';
import { useQuery } from '../lib/hooks.tsx';
import type { ConsentProof, SentMessageBody } from '../lib/api.ts';

// ---------------------------------------------------------------------------------------------
// The consent certificate (§2.3, visual §4.7, §7)
// ---------------------------------------------------------------------------------------------

export type ConsentCertificateProps = {
  proof: ConsentProof;
  tenantName: string;
  producedAt: string;
  onPrint?: () => void;
  /**
   * The signed-in viewer's own user id, so a released record can say "אתם" rather than the
   * releasing operator's own name when the viewer is the one who released it. Optional and purely
   * cosmetic: the component must render correctly (falling back to `proof.releasedBy`, then to
   * the raw id) without it, which is also what keeps it testable with `renderToStaticMarkup`
   * outside an auth provider.
   *
   * Release-UI gap list item 2 closed the contract gap this comment used to disclose:
   * `ConsentProof.releasedBy` now carries `{ userId, displayName, email }`, resolved server-side —
   * `releasedByUserId` alone is kept only as the last-resort fallback below.
   */
  viewerUserId?: string | null;
};

/**
 * The product's evidence object, and the only component that gets extra visual weight (§0).
 *
 * Three things that look like details and are not:
 *  - **`אימות זהות השולח: עבר ✔` is the ENTIRE user-facing surface of DMARC.** The word appears
 *    only inside the `[?]` tooltip. Exposing it further would train the owner to worry about
 *    something they cannot fix (§7 of the flows doc's exclusions list).
 *  - **Timestamps are absolute and carry `(שעון ישראל)`.** This is one of two screens whose
 *    times may be read by a third party who has no way to know what zone they are in (§6.3).
 *  - **The raw texts are quoted, not summarised.** `unicode-bidi: plaintext` on the block makes
 *    each line resolve its own direction, which is what makes a quoted mail that mixes an English
 *    header with a Hebrew body render correctly (visual §13.1).
 */
export function ConsentCertificate({
  proof, tenantName, producedAt, onPrint, viewerUserId,
}: ConsentCertificateProps) {
  const f = he.subscriberDetail.fields;
  /** Typed into a form: nobody's identity was checked at that point, and the certificate does not pretend it was. */
  const byForm = proof.requestKind === 'web_form';
  const singleOptIn = proof.mode === 'single_opt_in';
  // RT3-02/RT3-03: a per-RECORD fact. Once true, no identity-check line on this certificate may
  // render the ordinary `VerificationVerdict` — see `ReleaseVerdict` below and its own comment.
  const released = proof.trustBasis === 'operator_release';

  return (
    <article className="certificate">
      {/* Printed on every page (visual §7); hidden on screen. */}
      <div className="print-header print-only">
        {tenantName} · {he.subscriberDetail.certificateTitle} · <Machine value={proof.email} />
      </div>

      <h3 className="certificate__title">{he.subscriberDetail.certificateTitle}</h3>

      {released ? (
        <ReleaseNotice releasedAt={proof.releasedAt} releasedByUserId={proof.releasedByUserId}
          releasedBy={proof.releasedBy} viewerUserId={viewerUserId} />
      ) : null}

      <PairGrid className="certificate__pairs">
        <Pair label={f.senderAddress}>
          <span className="with-copy">
            <Machine value={proof.email} />
            <CopyButton value={proof.email} label={he.shell.copy} toastMessage={he.shell.copied} />
          </span>
        </Pair>
        <Pair label={f.modeAtJoin}>
          {proof.mode === 'double_opt_in' ? he.consentMode.double
            : proof.mode === 'single_opt_in' ? he.consentMode.single : '—'}
        </Pair>
      </PairGrid>

      <section className="certificate__group">
        <h4 className="certificate__group-title">{f.request}</h4>
        <PairGrid>
          <Pair label={f.requestReceived}>
            {proof.requestedAt ? formatEvidence(proof.requestedAt) : '—'}
          </Pair>
          <Pair label={byForm ? hf.address : f.requestFrom}><Machine value={proof.requestFromAddress} /></Pair>
          {byForm ? <Pair label={hf.requestedBy}>{hf.byForm}</Pair> : <Pair label={f.identityCheck}>
            {released
              ? <ReleaseVerdict verdict={proof.requestDmarc} />
              : <VerificationVerdict verdict={proof.requestDmarc} />}
          </Pair>}
        </PairGrid>
        {proof.requestRawText ? (
          <>
            <p className="certificate__quote-label">{byForm ? hf.text : f.requestText}</p>
            <Verbatim text={proof.requestRawText} />
          </>
        ) : null}
      </section>

      {singleOptIn ? (
        <p className="certificate__note">{he.subscriberDetail.singleOptInNote}</p>
      ) : (
        <section className="certificate__group">
          <h4 className="certificate__group-title">{f.confirmation}</h4>
          <PairGrid>
            <Pair label={f.confirmationReceived}>
              {proof.confirmedAt ? formatEvidence(proof.confirmedAt) : '—'}
            </Pair>
            <Pair label={f.confirmationFrom}>
              <Machine value={proof.confirmationFromAddress} />
            </Pair>
            <Pair label={f.identityCheck}>
              {released
                ? <ReleaseVerdict verdict={proof.confirmationDmarc} />
                : <VerificationVerdict verdict={proof.confirmationDmarc} />}
            </Pair>
          </PairGrid>
          {proof.confirmationRawText ? (
            <>
              <p className="certificate__quote-label">{f.confirmationText}</p>
              <Verbatim text={proof.confirmationRawText} />
            </>
          ) : null}
        </section>
      )}

      <footer className="certificate__footer">
        <PairGrid>
          <Pair label={f.internalId}>
            <span className="with-copy">
              <Machine value={proof.consentRecordId} />
              {proof.consentRecordId ? (
                <CopyButton value={proof.consentRecordId} label={he.shell.copy}
                  toastMessage={he.shell.copied} />
              ) : null}
            </span>
          </Pair>
          {proof.retainUntil
            ? <Pair label={f.retainUntil}>{formatDate(proof.retainUntil)}</Pair>
            : null}
        </PairGrid>
        {onPrint ? (
          <div className="certificate__actions">
            <Button variant="secondary" icon={<IconPrinter size={18} />} onClick={onPrint}>
              {he.subscriberDetail.print}
            </Button>
          </div>
        ) : null}
      </footer>

      <div className="print-footer print-only">
        {he.interpolate(he.subscriberDetail.producedAt, { when: formatEvidence(producedAt) }).join('')}
        {proof.consentRecordId ? ` · ${proof.consentRecordId}` : ''}
      </div>
    </article>
  );
}

/**
 * `עבר ✔` / `לא עבר ✖`, with the DMARC explanation behind a `[?]`.
 *
 * The check is an inline SVG and the word is always present: an icon font would not embed in the
 * printed PDF (visual §7), and colour alone would fail the greyscale print this document exists
 * to survive.
 */
export function VerificationVerdict({ verdict }: { verdict: string | null }) {
  const [open, setOpen] = useState(false);
  const passed = verdict === 'pass';
  return (
    <span className="verdict">
      <span className={passed ? 'verdict__pass' : 'verdict__fail'}>
        {passed ? <IconCheck size={14} /> : <IconX size={14} />}
        {passed ? he.subscriberDetail.verified : he.subscriberDetail.notVerified}
      </span>
      <button
        type="button" className="verdict__help" onClick={() => setOpen((v) => !v)}
        aria-expanded={open} aria-label={he.subscriberDetail.identityTooltip}
      >
        <IconQuestion size={16} />
      </button>
      {open ? <span className="verdict__tooltip" role="note">{he.subscriberDetail.identityTooltip}</span> : null}
    </span>
  );
}

/**
 * The certificate-level notice for an operator-released record (RT3-02/RT3-03). Rendered ONCE,
 * near the top, in the certificate's own violet — the same family `נחסם` uses (visual §2.4:
 * violet reads as "a distinct machine state", never as an error and never as success), which is
 * deliberately neither the danger red (reserved for a destructive control / a blocking finding)
 * nor the success green a verified record would carry.
 */
export function ReleaseNotice({
  releasedAt, releasedByUserId, releasedBy, viewerUserId,
}: {
  releasedAt: string | null; releasedByUserId: string | null;
  /** Gap list item 2: the resolved name, when the API's `users` join found one. `null` for a
   *  record the API could not (or, pre-fix, did not) resolve — falls back to the bare id. */
  releasedBy?: { userId: string; displayName: string; email: string } | null;
  viewerUserId?: string | null | undefined;
}) {
  const s = he.subscriberDetail;
  const isViewer = releasedByUserId && viewerUserId && releasedByUserId === viewerUserId;
  const name = releasedBy?.displayName || releasedBy?.email || null;
  return (
    <div className="certificate__release-notice">
      <p className="certificate__release-notice-title">
        <IconShield size={16} />
        {s.releaseNoticeTitle}
      </p>
      <p className="certificate__release-notice-body">{s.releaseNotice}</p>
      <PairGrid>
        <Pair label={s.releasedByLabel}>
          {isViewer ? s.releasedByYou : name ? (
            <UserText value={name} />
          ) : (
            <span className="with-copy">
              <span>{s.releasedByOther}</span>
              {releasedByUserId ? <Machine value={releasedByUserId} /> : null}
            </span>
          )}
        </Pair>
        <Pair label={s.releasedAtLabel}>
          {releasedAt ? formatEvidence(releasedAt) : '—'}
        </Pair>
      </PairGrid>
    </div>
  );
}

/**
 * Replaces `VerificationVerdict` on every identity-check line of a released certificate
 * (RT3-02/RT3-03) — NEVER the green `עבר` badge, even when `verdict` itself happens to read
 * `'pass'` (the certificate-level notice above already told the reader this record is an
 * override; a green badge two lines below it is exactly the byte-identical-to-verified rendering
 * RT3-02 found and closed). The REAL verdict is still shown, honestly, as plain text alongside —
 * `docs/32-api.md` §8: "render... the real DMARC verdict (fail/absent)".
 */
export function ReleaseVerdict({ verdict }: { verdict: string | null }) {
  const s = he.subscriberDetail;
  const word = verdict ? (s.dmarcResultWords[verdict] ?? verdict) : '—';
  return (
    <span className="verdict verdict--released">
      <span className="verdict__released">
        <IconShield size={14} />
        {s.notVerifiedReleased}
      </span>
      <span className="verdict__actual">{s.actualVerdictLabel}: {word}</span>
    </span>
  );
}

// ---------------------------------------------------------------------------------------------
// The two-button block (§3.1, visual §5.1) — the product's signature artifact
// ---------------------------------------------------------------------------------------------

export type PasteBlockProps = {
  fileName: string;
  sizeBytes: number;
  publicLinkUrl: string | null;
  requestAddress: string | null;
};

/**
 * Build the canonical plain-text block. This exact string is what goes on the clipboard and what
 * the mail builder will send, so it is produced ONCE and rendered from the same source.
 *
 * The divider is U+2500 here and hyphens in the mail (visual §13.3): in the app we control the
 * font, in a mail client a box-drawing character can render as tofu — a row of `□□□□□` at the top
 * of the product's signature artifact.
 */
export function buildPasteBlock(p: PasteBlockProps): string {
  const lines: string[] = [];
  const rule = '─'.repeat(30);
  lines.push(rule);
  lines.push(`${he.files.fileLabel} ${p.fileName} (${formatBytes(p.sizeBytes)})`);
  lines.push('');
  // Order is FIXED (§3.1 r5): filtered-internet first (larger audience, one step), email-only
  // second. Both always present — lint L-05 blocks a send that has only one.
  if (p.publicLinkUrl) {
    lines.push(he.files.audienceFiltered);
    lines.push(`  ${p.publicLinkUrl}`);
    lines.push('');
  }
  if (p.requestAddress) {
    lines.push(he.files.audienceEmailOnly);
    lines.push(`  ${he.files.replyInstruction}`);
    lines.push(`  ${p.requestAddress}`);
  }
  lines.push(rule);
  return lines.join('\n');
}

export function PasteBlock(props: PasteBlockProps) {
  return (
    <div className="paste-block" dir="rtl" lang="he">
      <span className="paste-block__rule">{'─'.repeat(30)}</span>
      {'\n'}
      <strong>{he.files.fileLabel}</strong>{` ${props.fileName} (${formatBytes(props.sizeBytes)})`}
      {'\n\n'}
      {props.publicLinkUrl ? (
        <>
          <span className="paste-block__label">{he.files.audienceFiltered}</span>{'\n  '}
          {/* Rendered as TEXT at the same weight as its surroundings (§5.1 r1): colouring it blue
              would teach the recipient it is a clickable thing, which for half the audience it is
              not. It is a string to read or type. */}
          <Prominent value={props.publicLinkUrl} />{'\n\n'}
        </>
      ) : null}
      {props.requestAddress ? (
        <>
          <span className="paste-block__label">{he.files.audienceEmailOnly}</span>{'\n  '}
          {he.files.replyInstruction}{'\n  '}
          <Prominent value={props.requestAddress} />{'\n'}
        </>
      ) : null}
      <span className="paste-block__rule">{'─'.repeat(30)}</span>
    </div>
  );
}

// ---------------------------------------------------------------------------------------------
// The verbatim echo (L3 — §4.8)
// ---------------------------------------------------------------------------------------------

/**
 * "What did you send people in my name?" — answered with the message itself.
 *
 * Fetched on demand rather than with the feed: re-rendering every message on a page of forty
 * events would be forty template renders for a disclosure that is usually closed.
 *
 * `max-height` with a fade is §4.8's spec, and so is the `[הצגה מלאה]` beside it: **a fade that
 * hides evidence is a trust bug**, so there is always a way to see all of it.
 */
export function SentMessage({ auditId }: { auditId: string }) {
  const [full, setFull] = useState(false);
  const { data, error, loading, refetch } = useQuery<SentMessageBody>(
    `/api/activity/messages/${auditId}`);

  if (loading) return <Loading label={he.shell.loading} />;
  if (error) {
    return <ErrorState title={he.errors.loadFailed} onRetry={refetch} retryLabel={he.errors.retry} />;
  }
  if (!data) return null;

  if (!data.available) {
    return (
      <div className="quote-frame">
        <div className="quote-frame__head">
          {he.templates[data.template] ?? data.template} · {formatDateTime(data.at)}
        </div>
      </div>
    );
  }

  return (
    <div className="quote-frame">
      <div className="quote-frame__head">
        {formatDateTime(data.at)}
        {data.to ? <> {' · '} <Machine value={data.to} /></> : null}
      </div>
      <div className="quote-frame__subject">{data.subject}</div>
      <div className={`quote-frame__body${full ? ' is-full' : ''}`}>
        <Verbatim text={data.textBody ?? ''} />
      </div>
      <button type="button" className="btn btn--text btn--sm" onClick={() => setFull((v) => !v)}>
        {full ? he.home.hideSentMail : he.home.showFull}
      </button>
    </div>
  );
}

// ---------------------------------------------------------------------------------------------
// Mail preview (§6.5)
// ---------------------------------------------------------------------------------------------

/**
 * The composer's preview panes.
 *
 * Visual §13.2 is binding and counter-intuitive: these render in **Arial/Tahoma at 16px/1.7,
 * never Assistant**, because the mail can never reference a webfont (§6.3). A preview in the
 * product's own typeface shows the owner a message that does not exist.
 *
 * The `טקסט בלבד` tab is the one place a monospace face is correct — it is what a hardened client
 * will use — and it carries a visible 72-character guide, because that is the wrap the plain part
 * must obey (§6.4).
 */
export function MailPreview({
  mode, subject: rawSubject, body: rawBody, fieldKeys,
}: { mode: 'rendered' | 'plain'; subject: string; body: string; /** Keys of the owner's own fields, where they are known. */ fieldKeys?: ReadonlySet<string> }) {
  // As a reader sees it, never the braces the owner typed. The own fields are asked for only when there are braces to read.
  const asked = useQuery<FieldList>(fieldKeys === undefined && /\{/.test(rawSubject + rawBody) ? '/api/subscriber-fields' : null).data?.fields;
  const known = fieldKeys ?? new Set((asked ?? []).map((f) => fieldKey(f.name)));
  const subject = sampleText(rawSubject, hw.preview.sampleName, known);
  const body = sampleText(rawBody, hw.preview.sampleName, known);
  if (mode === 'plain') {
    return (
      <div className="mail-preview mail-preview--plain">
        <div className="mail-preview__guide" aria-hidden />
        <pre className="mail-preview__plain-body">{`${subject}\n\n${body}`}</pre>
      </div>
    );
  }
  return (
    <div className="mail-preview" dir="auto">
      <div className="mail-preview__subject">{subject}</div>
      {/* Images stripped and links unstyled, on white — both audiences see the same thing here,
          which is itself the point: under a filter there is no styled version. */}
      <pre className="mail-preview__body">{body}</pre>
      {namesReader(rawSubject) || namesReader(rawBody) ? <p className="footnote">{hw.preview.sampleNote(hw.preview.sampleName)}</p> : null}
    </div>
  );
}
