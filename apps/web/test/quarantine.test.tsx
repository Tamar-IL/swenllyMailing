/**
 * apps/web/test/quarantine.test.tsx — the release/dismiss/diagnostics test corpus the frontend
 * brief asks for by name:
 *
 *   - confirmation content: the "does not override" list is present;
 *   - the certificate's released rendering never uses the verified badge;
 *   - the diagnostics panel keeps the untrusted list visually AND semantically separate, not
 *     colour-only;
 *   - the bulk cap is shown;
 *   - error rendering on 409 (a purged body, and the other non-2xx codes each surface a real
 *     sentence — never a silent failure);
 *   - bidi of LTR ids/addresses inside RTL text, in this screen's own surfaces.
 *
 * Same convention as the rest of this test lane (`components.test.tsx`'s own header,
 * `composer.test.tsx`'s): no fetch mock exists here, so `InboundScreen` itself (which fetches) is
 * not rendered — every assertion below drives the PRESENTATIONAL pieces it is built from
 * (`components/quarantine.tsx`, `components/evidence.tsx`'s certificate) and the pure error
 * mappers, which is what actually proves the rules hold.
 */
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { renderToStaticMarkup } from 'react-dom/server';
import { MemoryRouter } from 'react-router-dom';
import type { ReactElement } from 'react';
import {
  BulkReleaseForm, BulkReleaseResultView, BulkReleaseReview, DiagnosticsPanel,
  QuarantineDispositionNote, ReleaseExplainer,
  describeBulkReleaseError, describeDismissError, describeReleaseError,
} from '../src/components/quarantine.tsx';
import { ConsentCertificate } from '../src/components/evidence.tsx';
import { ApiError } from '../src/lib/api.ts';
import * as he from '../src/i18n/he.ts';
import type { ConsentProof, QuarantineDiagnostics } from '../src/lib/api.ts';

const render = (node: ReactElement): string =>
  renderToStaticMarkup(<MemoryRouter>{node}</MemoryRouter>);

/** Strip every tag and decode the handful of entities `renderToStaticMarkup` escapes (a plain
 * quote in the copy deck, e.g.): what is left is what a screen reader or a greyscale printer
 * conveys. */
const textOf = (html: string): string => html
  .replace(/<[^>]+>/g, '')
  .replace(/&quot;/g, '"').replace(/&#x27;/g, '\'').replace(/&lt;/g, '<').replace(/&gt;/g, '>')
  .replace(/&amp;/g, '&');

// ---------------------------------------------------------------------------------------------
// The release confirmation: what it does, and — the required test — what it does NOT override
// ---------------------------------------------------------------------------------------------

describe('ReleaseExplainer — the release confirmation content (docs/32-api.md §8)', () => {
  it('states what release does', () => {
    const text = textOf(render(<ReleaseExplainer />));
    assert.ok(text.includes(he.inbound.releaseWhatTitle));
    assert.ok(text.includes('אימות השולח'), 'must say the auth check is what gets overridden');
  });

  it('lists everything release does NOT override, as a real list — not a summary', () => {
    const html = render(<ReleaseExplainer />);
    const text = textOf(html);
    assert.ok(text.includes(he.inbound.releaseWhatNotTitle));
    // docs/32-api.md §8 / release.ts name: rate limits, sender binding, the confirm step for
    // unknown requesters, the file token — plus, since fix round 7A (RT4-01 rule 1), activation:
    // release never adds anyone to the list by itself.
    assert.equal(he.inbound.releaseWhatNotItems.length, 5);
    for (const item of he.inbound.releaseWhatNotItems) {
      assert.ok(text.includes(item), `must state "${item}" is NOT overridden`);
    }
    // A real <ul><li> list, not prose — testable and screen-reader navigable.
    assert.match(html, /<ul class="release-explainer__list">/);
    assert.equal((html.match(/<li>/g) ?? []).length, 5);
  });
});

// ---------------------------------------------------------------------------------------------
// The certificate's released rendering — RT3-02/RT3-03: NEVER the verified badge
// ---------------------------------------------------------------------------------------------

describe('ConsentCertificate: an operator-released record never renders the verified badge', () => {
  const releasedProof: ConsentProof = {
    subscriberId: 'sub-1', email: 'spoof@example.com', status: 'ACTIVE',
    consentRecordId: 'cr_01RELEASED', mode: 'double_opt_in', state: 'confirmed',
    requestedAt: '2026-09-03T11:32:07.000Z', requestFromAddress: 'spoof@example.com',
    requestDmarc: 'fail', requestRawText: 'אשמח להצטרף.',
    confirmedAt: '2026-09-03T11:35:41.000Z', confirmationFromAddress: 'spoof@example.com',
    confirmationDmarc: 'fail', confirmationRawText: 'כן',
    retainUntil: '2033-09-03T11:32:07.000Z', complete: true,
    trustBasis: 'operator_release',
    // `releasedBy: null` deliberately: this fixture covers the bare-uuid FALLBACK (the API could
    // not, or pre-gap-fix-item-2 did not, resolve a name) — see the dedicated describe block below
    // for the resolved-name rendering.
    releasedByUserId: 'user-42', releasedAt: '2026-09-08T09:00:00.000Z', releasedBy: null,
  };

  it('never prints the ordinary "עבר" verified word for either identity check', () => {
    const html = render(<ConsentCertificate proof={releasedProof} tenantName="ישראל כהן"
      producedAt="2026-09-08T12:00:00.000Z" />);
    // Neither verdict class from the ordinary VerificationVerdict may appear.
    assert.ok(!html.includes('verdict__pass'), 'a released record must never use the pass class');
    assert.ok(!textOf(html).includes(he.subscriberDetail.verified),
      'the bare "עבר" word must not appear — that is the exact laundering RT3-02 found');
  });

  it('renders the release notice — actor, timestamp — instead', () => {
    const html = render(<ConsentCertificate proof={releasedProof} tenantName="ישראל כהן"
      producedAt="2026-09-08T12:00:00.000Z" />);
    const text = textOf(html);
    assert.ok(text.includes(he.subscriberDetail.releaseNoticeTitle));
    assert.ok(text.includes('08/09/2026'), 'the release timestamp must be printed, absolute');
  });

  it('still shows the REAL dmarc verdict honestly (fail), not a forged pass', () => {
    const html = render(<ConsentCertificate proof={releasedProof} tenantName="ישראל כהן"
      producedAt="2026-09-08T12:00:00.000Z" />);
    const text = textOf(html);
    assert.ok(text.includes(he.subscriberDetail.dmarcResultWords['fail']!));
    assert.ok(text.includes(he.subscriberDetail.notVerifiedReleased));
  });

  it('says "אתם" when the viewer is the releasing user, and shows the id otherwise', () => {
    const asReleaser = textOf(render(<ConsentCertificate proof={releasedProof} tenantName="ת"
      producedAt="2026-09-08T12:00:00.000Z" viewerUserId="user-42" />));
    assert.ok(asReleaser.includes(he.subscriberDetail.releasedByYou));

    const asOther = render(<ConsentCertificate proof={releasedProof} tenantName="ת"
      producedAt="2026-09-08T12:00:00.000Z" viewerUserId="someone-else" />);
    assert.ok(!textOf(asOther).includes(he.subscriberDetail.releasedByYou));
    assert.ok(asOther.includes('user-42'), 'the raw actor id must still be shown, not hidden');
  });

  it('release-UI gap list item 2: shows the RESOLVED NAME, not a bare id, when the API resolved one', () => {
    const withName: ConsentProof = {
      ...releasedProof,
      releasedBy: { userId: 'user-42', displayName: 'מפעיל התמיכה', email: 'ops@shop.example' },
    };
    const asOther = render(<ConsentCertificate proof={withName} tenantName="ת"
      producedAt="2026-09-08T12:00:00.000Z" viewerUserId="someone-else" />);
    assert.ok(textOf(asOther).includes('מפעיל התמיכה'), 'the resolved display name must render');
    assert.ok(!asOther.includes('user-42'), 'the bare uuid must not leak once a name is resolved');

    // The viewer-is-the-releaser case still wins over the resolved name — "אתם" is always the
    // more specific, more human answer when it is true.
    const asReleaser = textOf(render(<ConsentCertificate proof={withName} tenantName="ת"
      producedAt="2026-09-08T12:00:00.000Z" viewerUserId="user-42" />));
    assert.ok(asReleaser.includes(he.subscriberDetail.releasedByYou));
    assert.ok(!asReleaser.includes('מפעיל התמיכה'));
  });

  it('a genuinely verified record is UNAFFECTED — still shows עבר, in green', () => {
    const verified: ConsentProof = {
      ...releasedProof, trustBasis: 'dmarc_verified', releasedByUserId: null, releasedAt: null,
      requestDmarc: 'pass', confirmationDmarc: 'pass',
    };
    const html = render(<ConsentCertificate proof={verified} tenantName="ת"
      producedAt="2026-09-08T12:00:00.000Z" />);
    assert.ok(html.includes('verdict__pass'));
    assert.ok(textOf(html).includes(he.subscriberDetail.verified));
    assert.ok(!textOf(html).includes(he.subscriberDetail.releaseNoticeTitle));
  });
});

// ---------------------------------------------------------------------------------------------
// The row disposition line — "the resulting event", in the release/dismiss vocabulary
// ---------------------------------------------------------------------------------------------

describe('QuarantineDispositionNote', () => {
  it('a released row states the actor, the time, and the resulting event', () => {
    const text = textOf(render(<QuarantineDispositionNote kind="released" when="08/09/2026, 09:00"
      detailWord="בקשת אישור הצטרפות נשלחה" />));
    assert.ok(text.includes(he.subscriberDetail.releasedByYou));
    assert.ok(text.includes('08/09/2026, 09:00'));
    assert.ok(text.includes('בקשת אישור הצטרפות נשלחה'));
  });

  it('a dismissed row states plainly that nothing happened', () => {
    const text = textOf(render(<QuarantineDispositionNote kind="dismissed" when="08/09/2026, 09:00" />));
    assert.ok(text.includes('לא בוצעה שום פעולה'));
  });
});

// ---------------------------------------------------------------------------------------------
// Errors — §5.2, driven on the 409 codes docs/32-api.md §8 documents, and a generic fallback so
// nothing is ever silent
// ---------------------------------------------------------------------------------------------

describe('release/dismiss/bulk errors: every non-2xx gets a real sentence, never silence', () => {
  it('409 body_purged is named for what it is', () => {
    const err = new ApiError(409, 'body_purged', 'purged');
    assert.equal(describeReleaseError(err), he.inbound.releaseBodyPurged);
  });

  it('409 already_dismissed (on release) and already_released (on dismiss) are distinguished', () => {
    assert.equal(
      describeReleaseError(new ApiError(409, 'already_dismissed', 'x')),
      he.inbound.releaseAlreadyDismissed);
    assert.equal(
      describeDismissError(new ApiError(409, 'already_released', 'x')),
      he.inbound.dismissAlreadyReleased);
  });

  it('409 address_no_longer_resolves is named', () => {
    assert.equal(
      describeReleaseError(new ApiError(409, 'address_no_longer_resolves', 'x')),
      he.inbound.releaseAddressNoLongerResolves);
  });

  it('404 not_found is named for each action, not the generic sentence', () => {
    assert.equal(describeReleaseError(new ApiError(404, 'not_found', 'x')), he.inbound.releaseNotFound);
    assert.equal(describeDismissError(new ApiError(404, 'not_found', 'x')), he.inbound.dismissNotFound);
  });

  it('offline (status 0) gets the shared offline sentence, not a save-failed one', () => {
    assert.equal(describeReleaseError(new ApiError(0, 'offline', 'x')), he.errors.offline);
    assert.equal(describeDismissError(new ApiError(0, 'offline', 'x')), he.errors.offline);
    assert.equal(describeBulkReleaseError(new ApiError(0, 'offline', 'x')), he.errors.offline);
  });

  // RT4-01 rule 3 (fix round 7A): the 409 an unverified deployment's bulk release now returns
  // must name the precondition, not the generic "try again in a moment" sentence.
  it('409 bulk_requires_verified_authresults is named precisely, not the generic bulk failure', () => {
    assert.equal(
      describeBulkReleaseError(new ApiError(409, 'bulk_requires_verified_authresults', 'x')),
      he.inbound.bulkReleaseRequiresVerified);
  });

  it('an unrecognised error still returns a real, non-empty sentence — never undefined/silent', () => {
    const unknown = new ApiError(500, 'internal_error', 'x');
    for (const text of [
      describeReleaseError(unknown), describeDismissError(unknown), describeBulkReleaseError(unknown),
      describeReleaseError(new Error('network')), describeReleaseError(null),
    ]) {
      assert.equal(typeof text, 'string');
      assert.ok(text.trim().length > 0);
    }
  });
});

// ---------------------------------------------------------------------------------------------
// Bulk release: the 200 cap is shown, and the review/result steps render honestly
// ---------------------------------------------------------------------------------------------

describe('Bulk release', () => {
  it('states the 200-row cap in the form step', () => {
    const text = textOf(render(
      <BulkReleaseForm windowHours={24} onWindowHoursChange={() => {}}
        senderDomain="" onSenderDomainChange={() => {}}
        acknowledged={false} onAcknowledge={() => {}} authresultsVerified={true} />));
    assert.ok(text.includes('200'), 'the 200-message cap must be visible before the owner commits');
  });

  it('carries the same what/what-not explainer a single release does', () => {
    const html = render(
      <BulkReleaseForm windowHours={24} onWindowHoursChange={() => {}}
        senderDomain="" onSenderDomainChange={() => {}}
        acknowledged={false} onAcknowledge={() => {}} authresultsVerified={true} />);
    assert.match(html, /release-explainer__list/);
  });

  // RT4-01 rule 3 (fix round 7A, `docs/review/31-red-team-pass4.md`): the button an operator would
  // otherwise reach for is not the only place the precondition must show — the form itself states
  // it, so it is visible before the operator has even opened the confirmation step.
  it('states the verified-authresults precondition when it is not yet met', () => {
    const text = textOf(render(
      <BulkReleaseForm windowHours={24} onWindowHoursChange={() => {}}
        senderDomain="" onSenderDomainChange={() => {}}
        acknowledged={false} onAcknowledge={() => {}} authresultsVerified={false} />));
    assert.ok(text.includes(he.inbound.bulkReleaseRequiresVerified),
      'an operator staring at this form while INBOUND_AUTHRESULTS_VERIFIED=false must see WHY '
      + 'bulk release is about to refuse, not only discover it after a 409');
  });

  it('does NOT show the precondition notice once verified', () => {
    const text = textOf(render(
      <BulkReleaseForm windowHours={24} onWindowHoursChange={() => {}}
        senderDomain="" onSenderDomainChange={() => {}}
        acknowledged={false} onAcknowledge={() => {}} authresultsVerified={true} />));
    assert.ok(!text.includes(he.inbound.bulkReleaseRequiresVerified));
  });

  it('the review step restates the window and cap, and shows "all domains" when none was given', () => {
    const text = textOf(render(<BulkReleaseReview windowHours={48} senderDomain="" />));
    assert.ok(text.includes('48'));
    assert.ok(text.includes(he.inbound.bulkReleaseReviewDomainAll));
  });

  it('the result view is honest when nothing was eligible', () => {
    const text = textOf(render(<BulkReleaseResultView result={{ eligible: 0, rows: [], capped: false }} />));
    assert.ok(text.includes(he.inbound.bulkReleaseNoneEligible));
  });

  it('the result view shows the capped note only when the server said capped', () => {
    const rows = Array.from({ length: 3 }, (_, i) => ({
      quarantineId: `q-${i}`, outcome: { kind: 'released' as const, intent: 'subscribe', detail: 'activated' },
    }));
    const capped = textOf(render(<BulkReleaseResultView result={{ eligible: 201, rows, capped: true }} />));
    assert.ok(capped.includes(he.inbound.bulkReleaseMoreEligible));

    const notCapped = textOf(render(<BulkReleaseResultView result={{ eligible: 3, rows, capped: false }} />));
    assert.ok(!notCapped.includes(he.inbound.bulkReleaseMoreEligible));
  });
});

// ---------------------------------------------------------------------------------------------
// The diagnostics panel — S-3 item 1 / RT3-01 / N-2
// ---------------------------------------------------------------------------------------------

describe('DiagnosticsPanel', () => {
  const base: QuarantineDiagnostics = {
    windowHours: 24, total: 12,
    counts: { pass: 3, fail: 8, absent: 1 },
    observedAuthservIds: [
      {
        authservId: 'mx.mailgun.org', source: 'provider_field',
        messageCount: 3, distinctSenderDomains: 2, headerCorroborated: true,
      },
    ],
    claimedBySendersUntrusted: [
      { authservId: 'attacker.example.com', messageCount: 8, distinctSenderDomains: 1 },
    ],
    configuredAuthservId: 'mx.mailgun.org',
    authresultsVerified: true,
  };

  it('keeps the untrusted list separate SEMANTICALLY: distinct sections with distinct headings', () => {
    const html = render(<DiagnosticsPanel data={base} />);
    assert.match(html, /diagnostics__section--trusted/);
    assert.match(html, /diagnostics__section--untrusted/);
    const text = textOf(html);
    assert.ok(text.includes(he.inbound.diagnosticsTrustedTitle));
    assert.ok(text.includes(he.inbound.diagnosticsUntrustedTitle));
    // The words "מהימנים"/"לא מהימנים" carry the distinction — not colour alone.
    assert.ok(he.inbound.diagnosticsTrustedTitle.includes('מהימנים'));
    assert.ok(he.inbound.diagnosticsUntrustedTitle.includes('לא מהימנים'));
  });

  it('keeps the untrusted list separate VISUALLY too (its own CSS class, not shared chrome)', () => {
    const html = render(<DiagnosticsPanel data={base} />);
    // The untrusted section's own modifier class carries a distinct border/background in
    // app.css — asserted here as "a distinct class exists", the CSS gate covers the rule itself.
    const untrustedBlock = /<section class="diagnostics__section diagnostics__section--untrusted">[\s\S]*?<\/section>/
      .exec(html)?.[0];
    assert.ok(untrustedBlock, 'the untrusted section must be its own element, not a coloured row');
  });

  it('never states the untrusted claim count as if it were evidence', () => {
    const text = textOf(render(<DiagnosticsPanel data={base} />));
    assert.ok(text.includes('אף פעם לא ראיה'), 'must say the untrusted bucket is never evidence');
  });

  it('shows per-id counts and corroboration for the trusted bucket', () => {
    const text = textOf(render(<DiagnosticsPanel data={base} />));
    assert.ok(text.includes('3') && text.includes(he.inbound.diagnosticsMessageCount));
    assert.ok(text.includes(he.inbound.diagnosticsCorroborated));
  });

  it('shows the configured id alongside the observed ones, and marks a match', () => {
    const text = textOf(render(<DiagnosticsPanel data={base} />));
    assert.ok(text.includes('mx.mailgun.org'));
    assert.ok(text.includes(he.inbound.diagnosticsMatches));
  });

  it('surfaces the "field-only pass, no corroborating header ever" alarm in the BLOCKING style', () => {
    const uncorroborated: QuarantineDiagnostics = {
      ...base,
      observedAuthservIds: [{ ...base.observedAuthservIds[0]!, headerCorroborated: false }],
    };
    const html = render(<DiagnosticsPanel data={uncorroborated} />);
    assert.match(html, /diagnostics-alarm/, 'must render the blocking-style alarm block');
    assert.match(html, /role="alert"/);
    const text = textOf(html);
    assert.ok(text.includes(he.inbound.diagnosticsAlarmTitle));
    // A link-free pointer to the runbook step — no href, just the section named in words.
    assert.ok(text.includes('סעיף 2 שלב (ה)'));
    assert.ok(!html.includes('<a '), 'the runbook pointer must be link-free, per the brief');
  });

  it('does NOT alarm when the trusted id has been corroborated', () => {
    const html = render(<DiagnosticsPanel data={base} />);
    assert.ok(!html.includes('diagnostics-alarm'));
  });

  it('a provider_header entry never triggers the alarm (corroboration is meaningless for it)', () => {
    const headerSourced: QuarantineDiagnostics = {
      ...base,
      observedAuthservIds: [{
        authservId: 'mx.mailgun.org', source: 'provider_header',
        messageCount: 1, distinctSenderDomains: 1, headerCorroborated: false,
      }],
    };
    const html = render(<DiagnosticsPanel data={headerSourced} />);
    assert.ok(!html.includes('diagnostics-alarm'));
  });

  it('shows the would-have-been counts and the total', () => {
    const text = textOf(render(<DiagnosticsPanel data={base} />));
    assert.ok(text.includes(he.inbound.diagnosticsWouldHaveBeen['pass']!));
    assert.ok(text.includes(he.inbound.diagnosticsWouldHaveBeen['fail']!));
    assert.ok(text.includes('12'));
  });

  it('empty trusted/untrusted buckets each state their own empty fact, not "no data"', () => {
    const empty: QuarantineDiagnostics = {
      windowHours: 24, total: 0, counts: {}, observedAuthservIds: [], claimedBySendersUntrusted: [],
      configuredAuthservId: 'mx.mailgun.org', authresultsVerified: true,
    };
    const text = textOf(render(<DiagnosticsPanel data={empty} />));
    assert.ok(text.includes(he.inbound.diagnosticsTrustedEmpty));
    assert.ok(text.includes(he.inbound.diagnosticsUntrustedEmpty));
    assert.ok(!text.includes('אין נתונים'));
  });
});

// ---------------------------------------------------------------------------------------------
// Bidi: LTR ids/addresses inside this screen's RTL prose (flows §6.4)
// ---------------------------------------------------------------------------------------------

describe('bidi on the quarantine surfaces — machine strings isolated inside RTL sentences', () => {
  it('an authserv id and a claimed sender domain are both isolated in <bdi> in the diagnostics panel', () => {
    const data: QuarantineDiagnostics = {
      windowHours: 24, total: 1,
      counts: { fail: 1 },
      observedAuthservIds: [{
        authservId: 'mx1.suspicious-mx.example.co.il', source: 'provider_field',
        messageCount: 1, distinctSenderDomains: 1, headerCorroborated: true,
      }],
      claimedBySendersUntrusted: [
        { authservId: 'attacker+injected@spoof.example.com', messageCount: 1, distinctSenderDomains: 1 },
      ],
      configuredAuthservId: 'mx1.suspicious-mx.example.co.il',
      authresultsVerified: true,
    };
    const html = render(<DiagnosticsPanel data={data} />);
    assert.match(html, /<bdi[^>]*>mx1\.suspicious-mx\.example\.co\.il<\/bdi>/);
    assert.match(html, /<bdi[^>]*>attacker\+injected@spoof\.example\.com<\/bdi>/);
  });

  it('a quarantineId is isolated inside the bulk result rows', () => {
    const html = render(<BulkReleaseResultView result={{
      eligible: 1, capped: false,
      rows: [{
        quarantineId: 'q_01J9X8ABCDEF-with-a-long-id-3f7a6b5c4d3e',
        outcome: { kind: 'released' },
      }],
    }} />);
    assert.match(html, /<bdi[^>]*class="ltr-machine truncate"[^>]*>/);
  });

  it('a sender domain typed into the bulk review is isolated, not concatenated raw', () => {
    const html = render(<BulkReleaseReview windowHours={24} senderDomain="gmail.com" />);
    assert.match(html, /<bdi[^>]*>gmail\.com<\/bdi>/);
  });

  it('the released actor id on the certificate is isolated', () => {
    const proof: ConsentProof = {
      subscriberId: 's', email: 'x@example.com', status: 'ACTIVE',
      consentRecordId: 'cr_1', mode: 'single_opt_in', state: 'confirmed',
      requestedAt: '2026-09-03T11:32:07.000Z', requestFromAddress: 'x@example.com',
      requestDmarc: 'absent', requestRawText: 'הי', confirmedAt: null,
      confirmationFromAddress: null, confirmationDmarc: null, confirmationRawText: null,
      retainUntil: null, complete: true,
      trustBasis: 'operator_release', releasedByUserId: '11111111-2222-3333-4444-555555555555',
      releasedAt: '2026-09-08T09:00:00.000Z', releasedBy: null, // the bare-uuid fallback path
    };
    const html = render(<ConsentCertificate proof={proof} tenantName="ת" producedAt="2026-09-08T12:00:00.000Z" />);
    assert.match(html, /<bdi[^>]*>11111111-2222-3333-4444-555555555555<\/bdi>/);
  });
});
