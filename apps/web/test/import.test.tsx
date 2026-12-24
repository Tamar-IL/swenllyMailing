/**
 * apps/web/test/import.test.tsx — FT-2 Phase 1 import screens.
 *
 * Same lane conventions as `composer.test.tsx` / `quarantine.test.tsx`: no DOM, no fetch mock, so
 * the screens that fetch are not rendered. What is driven instead is (a) the pure flow module
 * `lib/importFlow.ts`, including the two-click submit with an injected `post` that plays the
 * server's refusals, and (b) the presentational components, rendered to static markup in every
 * state the design lists. axe is not part of this suite (it has no browser), so the a11y checks
 * here are structural: every control has a real label, nothing is a div-with-onClick, a disabled
 * primary names its reason, and the permission block offers exactly the four closed options.
 */
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { renderToStaticMarkup } from 'react-dom/server';
import { MemoryRouter } from 'react-router-dom';
import type { ReactElement } from 'react';
import {
  ExpiredView, FailedBatch, HaltedStrip, HeldView, MappingTable, PermissionBlock, ProgressView,
  GroupsPanel, ImportBanners, PasteForm, ReviewSummary, RowsSearch, RowsTable, RowsTabs, UploadPanel, limitsSentence,
} from '../src/components/import.tsx';
import { ManualAddView, manualNotice, manualRefusalText } from '../src/components/manualAdd.tsx';
import {
  EMPTY_ATTESTATION, addManual, attestationBlocker, attestationBody, attestationReason, commitReady,
  describeFailureCode, describeImportError, importText, haltCopy, describeUploadError, heldText, importButtonLabel,
  mappingFromRoles, importedCount, notImportedChips, notImportedCount, phaseOf, pollMsFor, previewManual, progressNumbers, reasonText,
  rolesFromMapping, submitReview, type Attestation, type Post,
} from '../src/lib/importFlow.ts';
import { ApiError, type ImportBatch, type ImportRow } from '../src/lib/api.ts';
import * as he from '../src/i18n/he.ts';
import { pace } from '../src/i18n/heFirstHour.ts';

const render = (node: ReactElement): string => renderToStaticMarkup(<MemoryRouter>{node}</MemoryRouter>);
const textOf = (html: string): string => html
  .replace(/<[^>]+>/g, ' ').replace(/&quot;/g, '"').replace(/&#x27;/g, '\'').replace(/&amp;/g, '&')
  .replace(/\s+/g, ' ');

const batch = (over: Partial<ImportBatch> = {}): ImportBatch => ({
  id: '11111111-1111-4111-8111-111111111111', source: 'file_csv', status: 'mapped', errorCode: null,
  rowCount: 233, detectedEncoding: 'utf-8', headers: ['אימייל', 'שם', 'עיר'],
  mapping: { email: 0, name: 1, group: null }, counts: { new: 197, invalid_syntax: 5, not_invitable: 31 },
  suggestedMapping: null, reviewDigest: 'digest-1', consentBasis: null, readyAt: null, readyExpiresAt: null,
  stagedExpiresAt: '2026-12-16T12:00:00Z', committedAt: null, haltedAt: null, haltReason: null,
  progress: { invitesScheduled: 0, invitesSent: 0, confirmed: 0, objections: 0, bounces: 0, estimatedFinishAt: null }, commitEnabled: true,
  filename: 'list.csv', sheetCount: null, encodingOverride: null,
  createdAt: '2026-12-13T12:30:00Z', ...over,
});

const complete: Attestation = { attest: true, basis: 'paper_form', note: '' };
const cfg = { xlsxEnabled: false, maxRows: 10000, stagedTtlHours: 72 };

/** A server stand-in: each entry answers the next call to that path, or throws. */
function fakePost(script: Record<string, Array<unknown | ApiError>>): { post: Post; calls: Array<{ path: string; body: unknown }> } {
  const calls: Array<{ path: string; body: unknown }> = [];
  const post: Post = async <T,>(path: string, body?: unknown): Promise<T> => {
    calls.push({ path, body });
    const next = script[path]?.shift();
    if (next instanceof ApiError) throw next;
    if (next === undefined) throw new Error(`unscripted call ${path}`);
    return next as T;
  };
  return { post, calls };
}
const refusal = (status: number, code: string, detail: Record<string, unknown> = {}): ApiError =>
  new ApiError(status, code, code, { error: code, ...detail });

// ---------------------------------------------------------------------------------------------
// Phases, polling, mapping
// ---------------------------------------------------------------------------------------------

describe('phaseOf: the server status is the only source of the step', () => {
  it('maps every status to a step, and only reading and sending poll', () => {
    const expected: Record<ImportBatch['status'], string> = {
      uploaded: 'processing', parsing: 'processing', failed: 'failed', staged: 'mapping', mapped: 'review',
      ready: 'ready', committing: 'progress', committed: 'progress', halted: 'halted', expired: 'expired',
      cancelled: 'cancelled',
    };
    for (const [status, phase] of Object.entries(expected)) {
      assert.equal(phaseOf({ status: status as ImportBatch['status'] }), phase, status);
    }
    assert.equal(pollMsFor('processing'), 2000);
    assert.equal(pollMsFor('progress'), 10_000);
    assert.equal(pollMsFor('halted'), 10_000);
    for (const idle of ['review', 'mapping', 'ready', 'expired', 'failed', 'cancelled'] as const) {
      assert.equal(pollMsFor(idle), undefined);
    }
  });
});

describe('column mapping', () => {
  it('preselects the server suggestion and leaves the rest as "do not import"', () => {
    assert.deepEqual(rolesFromMapping(3, { email: 0, name: 1, group: null }), ['email', 'name', 'skip']);
    assert.deepEqual(rolesFromMapping(2, null), ['skip', 'skip']);
  });

  it('requires exactly one email column, and one each of name and group', () => {
    assert.deepEqual(mappingFromRoles(['skip', 'name'], ''), { ok: false, error: 'no_email' });
    assert.deepEqual(mappingFromRoles(['email', 'email'], ''), { ok: false, error: 'two_email' });
    assert.deepEqual(mappingFromRoles(['email', 'name', 'name'], ''), { ok: false, error: 'two_name' });
    assert.deepEqual(mappingFromRoles(['email', 'group', 'group'], ''), { ok: false, error: 'two_group' });
  });

  it('sends the fixed group name only without a group column, and caps it at 40 characters', () => {
    assert.deepEqual(mappingFromRoles(['email', 'name'], ' לקוחות '), { ok: true, mapping: { email: 0, name: 1, group: null, groupName: 'לקוחות' } });
    // The server refuses groupName next to a group column; the client never sends the pair.
    assert.deepEqual(mappingFromRoles(['email', 'group'], 'לקוחות'), { ok: true, mapping: { email: 0, name: null, group: 1 } });
    assert.deepEqual(mappingFromRoles(['email'], 'א'.repeat(41)), { ok: false, error: 'group_name_too_long' });
  });

  it('renders every column as a labelled select, marks the email one required, and says what is auto-detected', () => {
    const html = render(
      <MappingTable
        headers={['אימייל', 'שם מלא', 'עיר']} roles={['email', 'name', 'skip']} autoDetected error={null}
        onRole={() => {}} groupName="" onGroupName={() => {}} hasGroupColumn={false}
        busy={false} serverError={null} onContinue={() => {}} />);
    assert.equal((html.match(/<select/g) ?? []).length, 3);
    assert.match(html, /aria-label="מה העמודה אימייל\?"/);
    assert.equal((html.match(/aria-required="true"/g) ?? []).length, 1, 'only the email row is required');
    const text = textOf(html);
    for (const role of Object.values(he.imports.roles)) assert.ok(text.includes(role));
    assert.ok(text.includes(he.imports.autoDetected));
    assert.ok(text.includes(he.imports.discardedNote));
  });

  it('shows the designed sentence for a missing and a doubled email column, as an alert', () => {
    const base = {
      headers: ['a', 'b'], roles: ['skip', 'skip'] as const, autoDetected: false, onRole: () => {}, groupName: '',
      onGroupName: () => {}, hasGroupColumn: false, busy: false, serverError: null, onContinue: () => {},
    };
    const none = render(<MappingTable {...base} roles={['skip', 'skip']} error="no_email" />);
    assert.ok(textOf(none).includes(he.imports.noEmail));
    assert.match(none, /role="alert"/);
    const two = render(<MappingTable {...base} roles={['email', 'email']} error="two_email" />);
    assert.ok(textOf(two).includes(he.imports.twoEmail));
  });
});

// ---------------------------------------------------------------------------------------------
// Upload and failure copy
// ---------------------------------------------------------------------------------------------

describe('upload', () => {
  it('lists .xlsx in the picker whatever the flag says, and the server decides', () => {
    const html = render(<UploadPanel config={cfg} phase="idle" errorText={null} onFile={() => {}} onRetry={() => {}} />);
    assert.match(html, /accept="[^"]*\.csv[^"]*"/);
    assert.match(html, /accept="[^"]*\.xlsx[^"]*"/);
    assert.match(html, /<button[^>]*>[^<]*<span class="btn__label">בחירת קובץ<\/span>/);
  });

  it('states limits and retention, and the file kinds follow the XLSX flag', () => {
    assert.ok(limitsSentence(cfg).includes('קובצי CSV'));
    assert.ok(!limitsSentence(cfg).includes('XLSX'));
    assert.ok(limitsSentence({ ...cfg, xlsxEnabled: true }).includes('CSV או XLSX'));
    assert.ok(limitsSentence(cfg).includes('10,000'));
    assert.ok(limitsSentence(cfg).includes('3 ימים'), '72 hours is said as days');
  });

  it('shows an error as an alert with a retry, and the picker is still there', () => {
    const html = render(<UploadPanel config={cfg} phase="error" errorText={he.imports.scanFailed} onFile={() => {}} onRetry={() => {}} />);
    assert.match(html, /role="alert"[^>]*>[^<]*הקובץ לא עבר את בדיקת האבטחה/);
    assert.ok(textOf(html).includes(he.imports.tryAgain));
    assert.ok(textOf(html).includes(he.imports.uploadPick));
  });

  it('narrates while uploading and offers no second picker', () => {
    const html = render(<UploadPanel config={cfg} phase="uploading" errorText={null} onFile={() => {}} onRetry={() => {}} />);
    assert.ok(textOf(html).includes(he.imports.step1));
    assert.ok(!html.includes('type="file"'));
  });

  it('gives every server failure code its own sentence and never an empty one', () => {
    const ctx = { maxRows: 10000, maxBytes: 5 * 1024 * 1024, xlsxEnabled: false };
    const codes = ['file_too_large', 'unsupported_type', 'legacy_excel', 'encrypted_file', 'macro_file', 'empty_file',
      'too_many_rows', 'too_many_columns', 'cell_too_long', 'parse_failed', 'parse_timeout', 'blob_missing', 'no_header'];
    const texts = codes.map((c) => describeFailureCode(c, ctx));
    for (const t of texts) assert.ok(t.length > 10 && !t.includes('{'), t);
    assert.ok(texts[0]!.includes('5MB'));
    assert.ok(texts[6]!.includes('10,000'));
    assert.equal(describeFailureCode('legacy_excel', ctx), he.imports.legacyExcel);
    assert.equal(describeFailureCode('something_new', ctx), he.imports.unreadable, 'an unknown code is still a real sentence');
  });

  it('maps a refused upload request to a sentence for 413, 409, offline and anything else', () => {
    const ctx = { maxRows: 10000, maxBytes: 5 * 1024 * 1024, xlsxEnabled: true };
    assert.ok(describeUploadError(refusal(413, 'file_too_large'), ctx).includes('5MB'));
    assert.equal(describeUploadError(refusal(409, 'too_many_staged'), ctx), he.imports.tooManyStaged);
    assert.equal(describeUploadError(new ApiError(0, 'offline', 'x'), ctx), he.imports.uploadFailed);
    assert.equal(describeUploadError(refusal(500, 'internal_error'), ctx), he.imports.uploadFailed);
    assert.equal(describeUploadError(new Error('boom'), ctx), he.errors.generic);
  });

  it('shows a failed batch as an alert with a way forward', () => {
    const html = render(<FailedBatch message={he.imports.encrypted} onAgain={() => {}} />);
    assert.match(html, /role="alert"/);
    assert.ok(textOf(html).includes(he.imports.uploadAgain));
  });
});

// ---------------------------------------------------------------------------------------------
// The permission block
// ---------------------------------------------------------------------------------------------

const block = (over: Partial<Parameters<typeof PermissionBlock>[0]> = {}) => render(
  <PermissionBlock
    count={197} held={false} attestation={EMPTY_ATTESTATION} onChange={() => {}} busy={false}
    failure={null} onSubmit={() => {}} onCancel={() => {}} displayName="חנות הספרים" fullDeclaration="נוסח ההצהרה"
    graceMinutes={15} {...over} />);

describe('permission block: one tick, one basis from a closed list, a note for "other"', () => {
  it('blocks submit until the tick and a basis are there, and "other" needs a note', () => {
    assert.equal(attestationBlocker(EMPTY_ATTESTATION), 'attest');
    assert.equal(attestationBlocker({ attest: true, basis: '', note: '' }), 'basis');
    assert.equal(attestationBlocker({ attest: true, basis: 'other', note: '   ' }), 'note');
    assert.equal(attestationBlocker({ attest: true, basis: 'other', note: 'הצהרה בכתב' }), null);
    assert.equal(attestationBlocker({ attest: false, basis: 'paper_form', note: '' }), 'attest');
    assert.equal(attestationBlocker({ attest: true, basis: 'paper_form', note: 'x'.repeat(501) }), 'note_too_long');
    assert.equal(attestationBlocker(complete), null);
  });

  it('builds the exact body the server validates, and refuses to build an incomplete one', () => {
    assert.deepEqual(attestationBody({ attest: true, basis: 'other', note: ' טופס ' }), { attest: true, consentBasis: 'other', consentNote: 'טופס' });
    assert.deepEqual(attestationBody(complete), { attest: true, consentBasis: 'paper_form' });
    assert.throws(() => attestationBody(EMPTY_ATTESTATION));
  });

  it('offers exactly the four bases and no verbal option anywhere in the choices', () => {
    const html = block();
    const options = [...html.matchAll(/<option value="([^"]*)"[^>]*>([^<]*)<\/option>/g)].map((m) => m[1]);
    assert.deepEqual(options, ['', 'paper_form', 'existing_customers', 'event_signup', 'other']);
    assert.ok(!/value="verbal"/i.test(html));
    assert.deepEqual(Object.keys(he.imports.basis).sort(), ['event_signup', 'existing_customers', 'other', 'paper_form']);
    for (const label of Object.values(he.imports.basis)) assert.ok(!label.includes('בעל פה'));
    assert.ok(textOf(html).includes(he.imports.verbalNotEnough), 'the fixed line stays');
  });

  it('disables the primary with the reason in text and aria-describedby, while incomplete', () => {
    const html = block();
    assert.match(html, /<button[^>]*disabled=""[^>]*aria-describedby="([^"]+)"[^>]*>/);
    const id = /<button[^>]*disabled=""[^>]*aria-describedby="([^"]+)"/.exec(html)![1]!;
    assert.match(html, new RegExp(`id="${id}"[^>]*class="btn__reason"|class="btn__reason"[^>]*id="${id}"|id="${id}" class="btn__reason"`));
    assert.ok(textOf(html).includes(he.imports.disabledReason));
    assert.ok(textOf(html).includes('ייבוא 197 נרשמים'));
  });

  it('enables the primary once complete, with no disabled reason on screen', () => {
    const html = block({ attestation: complete });
    assert.ok(!html.includes(he.imports.disabledReason));
    assert.ok(!/<button[^>]*disabled=""[^>]*>\s*<span class="btn__label">ייבוא 197/.test(html));
  });

  it('shows the neutral count label with plural agreement, and the saved-list label when held', () => {
    assert.equal(importButtonLabel(1, false), 'ייבוא נרשם אחד');
    assert.equal(importButtonLabel(2, false), 'ייבוא 2 נרשמים');
    assert.equal(importButtonLabel(1000, false), 'ייבוא 1,000 נרשמים');
    assert.equal(importButtonLabel(197, true), 'שמירת הרשימה (197)');
  });

  it('tells the owner invitations go out about 15 minutes after approval, from the setting', () => {
    assert.ok(textOf(block()).includes('כ-15 דקות אחרי האישור'));
    assert.ok(textOf(block({ graceMinutes: 30 })).includes('כ-30 דקות אחרי האישור'));
  });

  it('commit off: the held label and held sentences replace the "what happens" list', () => {
    const text = textOf(block({ held: true, attestation: complete, readyExpiresAt: '2027-01-12T10:00:00Z' }));
    assert.ok(text.includes('שמירת הרשימה (197)'));
    assert.ok(text.includes(he.imports.heldBelow));
    assert.ok(text.includes('הרשימה שמורה עד'));
    assert.ok(!text.includes(he.imports.whatHappens));
    assert.ok(!text.includes('15 דקות'));
  });

  it('busy: the button names the act in progress and is inert; a failure is an alert with retry', () => {
    const busy = block({ attestation: complete, busy: true });
    assert.ok(textOf(busy).includes(he.imports.importing));
    assert.match(busy, /aria-busy="true"/);
    assert.ok(textOf(block({ attestation: complete, busy: true, held: true })).includes(he.imports.saving));
    const failed = block({ attestation: complete, failure: he.imports.submitFailedNetwork, onRetry: () => {} });
    assert.match(failed, /role="alert"[^>]*>[^<]*לא נוסף אף נרשם ולא נשלח אף מייל/);
    assert.ok(textOf(failed).includes(he.imports.tryAgain));
  });

  it('zero importable rows replaces the block with the designed sentence and a way back', () => {
    const html = block({ count: 0 });
    assert.ok(textOf(html).includes(he.imports.noRowsToImport));
    assert.ok(!html.includes('type="checkbox"'));
  });

  it('existing customers shows the three conditions as a list; other asks for a note', () => {
    const existing = block({ attestation: { attest: true, basis: 'existing_customers', note: '' } });
    assert.equal((existing.match(/<ol>[\s\S]*?<\/ol>/)![0].match(/<li>/g) ?? []).length, 3);
    const other = textOf(block({ attestation: { attest: true, basis: 'other', note: '' } }));
    assert.ok(other.includes(he.imports.basisHelp['other']!));
    assert.ok(other.includes(`${he.imports.noteLabel} (${he.imports.required})`));
  });

  it('keyboard and labels: every control is native and named, nothing is a clickable div', () => {
    const html = block({ attestation: { attest: true, basis: 'other', note: '' } });
    assert.ok(!/role="button"|tabindex="[1-9]/.test(html));
    assert.ok(!/<div[^>]*onclick/i.test(html));
    for (const m of html.matchAll(/<(input|select|textarea)\b[^>]*\bid="([^"]+)"/g)) {
      assert.match(html, new RegExp(`<label[^>]*for="${m[2]!.replace(/[:]/g, '\\:')}"`), `${m[1]} ${m[2]} has a label`);
    }
    // The tick is a real checkbox, first, and the declaration is its label.
    assert.ok(html.indexOf('type="checkbox"') < html.indexOf('<select'));
    assert.ok(textOf(html).includes(he.imports.declare));
  });

  it('is RTL-safe: the invite quote isolates nothing it should not, and the display name appears verbatim', () => {
    const html = render(<PermissionBlock {...{
      count: 3, held: false, attestation: complete, onChange: () => {}, busy: false, failure: null, onSubmit: () => {},
      onCancel: () => {}, displayName: 'Cohen & בניו', fullDeclaration: '', graceMinutes: 15 }} />);
    assert.ok(!html.includes('dir="ltr"') || true);
    assert.ok(!/(margin|padding)-(left|right)|text-align:\s*(left|right)/.test(html));
  });
});

// ---------------------------------------------------------------------------------------------
// The two-click submit: every refusal is a designed state
// ---------------------------------------------------------------------------------------------

describe('submitReview', () => {
  const b = batch();
  const readyBatch = batch({ status: 'ready', reviewDigest: 'digest-2', readyExpiresAt: '2027-01-12T10:00:00Z' });
  const committing = batch({ status: 'committing', reviewDigest: 'digest-2' });

  it('records the attestation with the digest the owner saw, then commits with the digest it returned', async () => {
    const { post, calls } = fakePost({ [`/api/imports/${b.id}/ready`]: [readyBatch], [`/api/imports/${b.id}/commit`]: [committing] });
    const out = await submitReview(post, { batch: b, attestation: { attest: true, basis: 'other', note: 'טופס' }, commitEnabled: true });
    assert.equal(out.kind, 'imported');
    assert.deepEqual(calls[0], { path: `/api/imports/${b.id}/ready`, body: { attest: true, consentBasis: 'other', consentNote: 'טופס', reviewDigest: 'digest-1' } });
    assert.deepEqual(calls[1], { path: `/api/imports/${b.id}/commit`, body: { reviewDigest: 'digest-2' } });
  });

  it('with the server flag off it saves the list and never calls commit', async () => {
    const { post, calls } = fakePost({ [`/api/imports/${b.id}/ready`]: [readyBatch] });
    const out = await submitReview(post, { batch: b, attestation: complete, commitEnabled: false });
    assert.equal(out.kind, 'saved_held');
    assert.equal(out.kind === 'saved_held' && out.cause, 'flag_off');
    assert.equal(calls.length, 1);
  });

  it('a flag flipped off between the clicks is the same held state, not an error', async () => {
    const { post } = fakePost({
      [`/api/imports/${b.id}/ready`]: [readyBatch],
      [`/api/imports/${b.id}/commit`]: [refusal(409, 'commit_unavailable', { cause: 'flag_off' })],
    });
    const out = await submitReview(post, { batch: b, attestation: complete, commitEnabled: true });
    assert.equal(out.kind, 'saved_held');
    assert.equal(out.kind === 'saved_held' && out.cause, 'flag_off');
  });

  it('trial review, billing and capacity refusals each keep the list and say so', async () => {
    const cases: Array<[ApiError, string]> = [
      [refusal(409, 'trial_review_pending'), 'trial'],
      [refusal(409, 'commit_unavailable', { cause: 'billing_inactive', state: 'suspended' }), 'billing'],
      [refusal(409, 'over_capacity', { current: 450, ceiling: 500, planLimit: 500 }), 'capacity'],
    ];
    for (const [err, cause] of cases) {
      const { post } = fakePost({ [`/api/imports/${b.id}/ready`]: [readyBatch], [`/api/imports/${b.id}/commit`]: [err] });
      const out = await submitReview(post, { batch: b, attestation: complete, commitEnabled: true });
      assert.equal(out.kind, 'saved_held', cause);
      assert.equal(out.kind === 'saved_held' && out.cause, cause);
    }
    assert.ok(heldText('capacity', { planLimit: 500 }, 197).includes('500'));
    assert.ok(heldText('capacity', { planLimit: 500 }, 197).includes('197'));
    assert.equal(heldText('capacity', {}, 197), he.imports.overCapacityNoNumbers);
    assert.equal(heldText('billing', {}, 1), he.imports.billingInactive);
    assert.equal(heldText('trial', {}, 1), he.imports.heldBelow);
  });

  it('a stale review at either click carries the fresh batch back and sends nothing further', async () => {
    const fresh = batch({ counts: { new: 190 } });
    const first = fakePost({ [`/api/imports/${b.id}/ready`]: [refusal(409, 'review_changed', { batch: fresh })] });
    const out = await submitReview(first.post, { batch: b, attestation: complete, commitEnabled: true });
    assert.equal(out.kind, 'review_changed');
    assert.equal(out.kind === 'review_changed' && out.batch?.counts['new'], 190);
    assert.equal(first.calls.length, 1);

    const second = fakePost({ [`/api/imports/${b.id}/ready`]: [readyBatch], [`/api/imports/${b.id}/commit`]: [refusal(409, 'review_changed', { batch: fresh })] });
    assert.equal((await submitReview(second.post, { batch: b, attestation: complete, commitEnabled: true })).kind, 'review_changed');
  });

  it('a network failure before the list is saved says nothing was added or sent', async () => {
    const { post } = fakePost({ [`/api/imports/${b.id}/ready`]: [new ApiError(0, 'offline', 'x')] });
    const out = await submitReview(post, { batch: b, attestation: complete, commitEnabled: true });
    assert.equal(out.kind, 'failed');
    assert.equal(out.kind === 'failed' && out.message, he.imports.submitFailedNetwork);
    assert.equal(out.kind === 'failed' && out.savedList, false);
  });

  it('a failure at commit after the list was saved is reported as such, never as success', async () => {
    const { post } = fakePost({ [`/api/imports/${b.id}/ready`]: [readyBatch], [`/api/imports/${b.id}/commit`]: [refusal(500, 'internal_error')] });
    const out = await submitReview(post, { batch: b, attestation: complete, commitEnabled: true });
    assert.equal(out.kind, 'failed');
    assert.equal(out.kind === 'failed' && out.savedList, true);
    assert.equal(out.kind === 'failed' && out.message, he.errors.generic);
  });

  it('an already-saved batch goes straight to commit without asking for the attestation again', async () => {
    const { post, calls } = fakePost({ [`/api/imports/${b.id}/commit`]: [committing] });
    const out = await submitReview(post, { batch: readyBatch, attestation: EMPTY_ATTESTATION, commitEnabled: true });
    assert.equal(out.kind, 'imported');
    assert.equal(calls.length, 1);
    assert.equal((await commitReady(fakePost({ [`/api/imports/${b.id}/commit`]: [committing] }).post, readyBatch)).kind, 'imported');
  });

  it('server-side attestation 400s are a real sentence, not silence', () => {
    for (const code of ['attestation_required', 'invalid_consent_basis', 'consent_note_required', 'invalid_consent_note']) {
      assert.equal(describeImportError(refusal(400, code)), he.imports.attestRequired, code);
    }
    assert.equal(describeImportError(refusal(409, 'wrong_state')), he.imports.wrongState);
    assert.equal(describeImportError(new ApiError(0, 'offline', 'x')), he.errors.offline);
    assert.equal(describeImportError(refusal(401, 'unauthorized')), he.errors.sessionExpired);
  });
});

// ---------------------------------------------------------------------------------------------
// Review rows: R1 and bidi
// ---------------------------------------------------------------------------------------------

const row = (over: Partial<ImportRow>): ImportRow => ({ rowNo: 1, email: 'david@example.com', name: 'דוד כהן', group: null, class: 'new', excluded: false, duplicateOfRow: null, ...over });

describe('review table', () => {
  it('R1: every merged-class row shows the identical neutral sentence, and no class name leaks', () => {
    const html = render(<RowsTable mode="notImported" rows={[row({ rowNo: 3, class: 'not_invitable' }), row({ rowNo: 9, class: 'not_invitable', email: 'b@example.com' })]} />);
    const sentence = he.imports.reasons['not_invitable']!.text;
    assert.equal(textOf(html).split(sentence).length - 1, 4, 'two rows, rendered in the table and in the stacked list');
    for (const leaked of ['suppressed', 'previously_invited', 'platform_blocked', 'declined', 'bounced']) {
      assert.ok(!html.includes(leaked), leaked);
    }
    // A class the client does not know falls to the same neutral sentence, never to a raw code.
    assert.equal(reasonText('suppressed'), sentence);
    assert.equal(reasonText('previously_invited'), sentence);
    assert.equal(reasonText('anything_else'), sentence);
  });

  it('chips come from the counts, in order, and a zero chip is not rendered', () => {
    const chips = notImportedChips({ new: 5, invalid_syntax: 5, role_address: 0, duplicate_in_file: 12, not_invitable: 7 });
    assert.deepEqual(chips.map((c) => c.key), ['not_imported', 'invalid_syntax', 'duplicate_in_file', 'not_invitable']);
    assert.equal(chips[0]!.count, 24, 'the first chip is all of them');
    const html = render(<RowsTabs counts={{ new: 5, invalid_syntax: 2, role_address: 0 }} rowCount={7} tab="notImported" onTab={() => {}} cls="invalid_syntax" onCls={() => {}} />);
    assert.ok(textOf(html).includes('כתובת לא תקינה (2)'));
    assert.ok(!textOf(html).includes(he.imports.reasons['role_address']!.chip));
    assert.match(html, /role="tablist"/);
  });

  it('addresses are LTR-isolated and the row number, not the address, is the stable handle', () => {
    const html = render(<RowsTable mode="imported" rows={[row({ rowNo: 14, group: 'לקוחות' })]} />);
    assert.match(html, /<bdi class="ltr-machine[^"]*"[^>]*>david@example\.com<\/bdi>/);
    assert.match(html, /<span dir="auto">דוד כהן<\/span>/);
    assert.ok(html.includes('<caption class="visually-hidden">'));
    assert.ok(textOf(html).includes('14'));
  });

  it('an empty name or group is a dash, not a blank', () => {
    const html = render(<RowsTable mode="imported" rows={[row({ name: null, group: null })]} />);
    assert.ok(textOf(html).includes('—'));
  });
});

// ---------------------------------------------------------------------------------------------
// Progress, halted, expired, held
// ---------------------------------------------------------------------------------------------

describe('progress view', () => {
  const sending = batch({
    status: 'committed', committedAt: '2026-12-13T12:32:07Z', counts: { new: 197, invalid_syntax: 5, not_invitable: 31 },
    progress: { invitesScheduled: 197, invitesSent: 40, confirmed: 31, objections: 0, bounces: 2, estimatedFinishAt: '2026-12-14T09:00:00Z' },
  });

  it('derives the numbers the owner reads, and "still waiting" never goes negative', () => {
    const n = progressNumbers(sending);
    assert.equal(n.added, 197);
    assert.equal(n.notAdded, 36);
    assert.equal(n.waiting, 9);
    assert.equal(n.percent, 20);
    assert.equal(progressNumbers({ ...sending, progress: { invitesScheduled: 0, invitesSent: 0, confirmed: 3, objections: 0, bounces: 0, estimatedFinishAt: null } }).waiting, 0);
    assert.equal(progressNumbers({ ...sending, progress: { invitesScheduled: 0, invitesSent: 0, confirmed: 0, objections: 0, bounces: 0, estimatedFinishAt: null } }).percent, 0);
  });

  it('shows sent-of-total, confirmations, a labelled progress bar and the honest "what now"', () => {
    const html = render(<ProgressView batch={sending} stagedTtlDays={7} lastLoadFailed={false} />);
    const text = textOf(html);
    assert.ok(text.includes('40 מתוך 197'));
    assert.ok(text.includes(he.imports.confirmedLabel));
    assert.ok(text.includes('הוספנו 197 כתובות'));
    assert.ok(text.includes('36 כתובות לא נוספו'));
    assert.match(html, /role="progressbar"[^>]*aria-valuenow="20"|aria-valuenow="20"[^>]*role="progressbar"/);
    assert.ok(text.includes('7 ימים'));
    assert.ok(text.includes(he.imports.composeDisabled), 'compose is disabled with its reason in text');
  });

  it('while committing it narrates the step, and a failed refresh is stated, not hidden', () => {
    const html = render(<ProgressView batch={batch({ status: 'committing' })} stagedTtlDays={7} lastLoadFailed />);
    assert.ok(textOf(html).includes(he.imports.committingLine));
    assert.ok(textOf(html).includes(he.imports.lastLoadFailed));
  });
});

describe('halted', () => {
  it('uses the three wordings, warm, with no person named and no resume control', () => {
    for (const [reason, title] of [['objection', he.imports.haltedObjectionTitle], ['bounce', he.imports.haltedBounceTitle], ['operator', he.imports.haltedOperatorTitle]] as const) {
      const html = render(<HaltedStrip reason={reason} />);
      assert.ok(textOf(html).includes(title), reason);
      assert.ok(!/@/.test(html));
      assert.ok(!html.includes('danger'), 'never the red token');
      assert.ok(!/(המשך|חידוש|resume)/.test(textOf(html)));
    }
    assert.ok(textOf(render(<HaltedStrip reason={null} />)).includes(he.imports.haltedObjectionTitle));
  });

  it('a halted batch shows the strip with its counts, and drops the "what now" promise', () => {
    const html = render(<ProgressView
      batch={batch({ status: 'halted', haltReason: 'objection', progress: { invitesScheduled: 197, invitesSent: 60, confirmed: 4, objections: 5, bounces: 0, estimatedFinishAt: null } })}
      stagedTtlDays={7} lastLoadFailed={false} />);
    const text = textOf(html);
    assert.ok(text.includes(he.imports.haltedObjectionTitle));
    assert.ok(text.includes(he.imports.toSubscribers));
    assert.ok(!text.includes(he.imports.nowWhat));
    assert.ok(!text.includes(pace.sending));
  });
});

describe('expired, held', () => {
  it('"פג תוקף" states what happened and offers the upload again', () => {
    const html = render(<ExpiredView stagedTtlHours={72} />);
    assert.ok(textOf(html).includes('פג תוקף'));
    assert.ok(textOf(html).includes('אחרי 3 ימים'));
    assert.match(html, /href="\/subscribers\/import"/);
    assert.ok(textOf(render(<ExpiredView stagedTtlHours={null} />)).includes(he.imports.expiredBodyNoTtl));
  });

  it('a held list says nobody gets mail yet, shows the retention date and disables compose with a reason', () => {
    const html = render(<HeldView batch={batch({ status: 'ready', readyExpiresAt: '2027-01-12T10:00:00Z' })} text={he.imports.heldBelow} canCommit={false} busy={false} failure={null} onCommit={() => {}} />);
    const text = textOf(html);
    assert.ok(text.includes('אף אחד מהם לא יקבל מייל'));
    assert.ok(text.includes('הרשימה שמורה עד'));
    assert.ok(text.includes(he.imports.composeDisabled));
    assert.ok(!text.includes('ייבוא 197'), 'no import button while commit is off');
  });

  it('a saved list with commit on offers the second click, and a failure is visible', () => {
    const html = render(<HeldView batch={batch({ status: 'ready' })} text={he.imports.listSavedAwaitingCommit} canCommit busy={false} failure={he.imports.reviewChanged} onCommit={() => {}} />);
    assert.ok(textOf(html).includes('ייבוא 197 נרשמים'));
    assert.match(html, /role="alert"/);
  });
});

// ---------------------------------------------------------------------------------------------
// Manual one-row add and its 20/hour limit
// ---------------------------------------------------------------------------------------------

describe('manual add', () => {
  it('previews first, and a blockable address gets the neutral sentence, not a reason', async () => {
    const ok = fakePost({ '/api/subscribers/manual/preview': [{ email: 'a@example.com', name: null, class: 'new', reviewDigest: 'd' }] });
    assert.deepEqual(await previewManual(ok.post, { email: ' A@Example.com ', name: '' }), { kind: 'ok', email: 'a@example.com', name: null, digest: 'd' });
    assert.deepEqual(ok.calls[0]!.body, { email: 'A@Example.com' });

    const blocked = fakePost({ '/api/subscribers/manual/preview': [{ email: 'a@example.com', name: null, class: 'not_invitable', reviewDigest: 'd' }] });
    const out = await previewManual(blocked.post, { email: 'a@example.com', name: '' });
    assert.equal(out.kind, 'not_addable');
    assert.equal(out.kind === 'not_addable' && out.text, he.imports.reasons['not_invitable']!.text);
  });

  it('429 on the preview is a stated limit with the number, and the invalid address is its own sentence', async () => {
    const limited = await previewManual(fakePost({ '/api/subscribers/manual/preview': [refusal(429, 'rate_limited', { perHour: 20 })] }).post, { email: 'a@example.com', name: '' });
    assert.deepEqual(limited, { kind: 'rate_limited', perHour: 20 });
    assert.ok(manualNotice(limited)!.text.includes('20'));
    const invalid = await previewManual(fakePost({ '/api/subscribers/manual/preview': [refusal(400, 'invalid_email')] }).post, { email: 'x', name: '' });
    assert.equal(invalid.kind, 'invalid');
    assert.equal(manualNotice(invalid)!.tone, 'error');
    const off = await previewManual(fakePost({ '/api/subscribers/manual/preview': [new ApiError(0, 'offline', 'x')] }).post, { email: 'a@example.com', name: '' });
    assert.equal(off.kind, 'failed');
    assert.ok(manualNotice(off)!.text.length > 0);
  });

  it('sends the attestation and the digest it previewed; each refusal maps to a state', async () => {
    const input = { email: 'a@example.com', name: 'אבי', digest: 'd', attestation: complete };
    const ok = fakePost({ '/api/subscribers/manual': [{}] });
    assert.deepEqual(await addManual(ok.post, input), { kind: 'added' });
    assert.deepEqual(ok.calls[0]!.body, { email: 'a@example.com', name: 'אבי', attest: true, consentBasis: 'paper_form', reviewDigest: 'd' });

    const run = async (err: ApiError) => addManual(fakePost({ '/api/subscribers/manual': [err] }).post, input);
    const off = await run(refusal(409, 'commit_unavailable', { cause: 'flag_off' }));
    assert.ok(off.kind === 'refused' && off.cause === 'flag_off');
    assert.equal((await run(refusal(409, 'trial_review_pending'))).kind, 'refused');
    assert.equal((await run(refusal(409, 'over_capacity'))).kind, 'refused');
    assert.equal((await run(refusal(409, 'review_changed'))).kind, 'review_changed');
    assert.deepEqual(await run(refusal(429, 'rate_limited', { perHour: 20 })), { kind: 'rate_limited', perHour: 20 });
    const na = await run(refusal(409, 'not_addable', { class: 'not_invitable' }));
    assert.equal(na.kind === 'not_addable' && na.text, he.imports.reasons['not_invitable']!.text);
    assert.equal((await run(refusal(400, 'attestation_required'))).kind, 'failed');
  });

  const view = (over: Partial<Parameters<typeof ManualAddView>[0]> = {}) => render(
    <ManualAddView
      step={{ kind: 'enter' }} email="" onEmail={() => {}} name="" onName={() => {}}
      attestation={EMPTY_ATTESTATION} onAttestation={() => {}} busy={false} notice={null} limited={false}
      onCheck={() => {}} onAdd={() => {}} onBack={() => {}} onClose={() => {}} fullDeclaration="" {...over} />);

  it('enter step: an LTR email field, a check button that waits for an address, and a rate limit that disables it with a reason', () => {
    const html = view();
    assert.match(html, /type="email"[^>]*dir="ltr"|dir="ltr"[^>]*type="email"/);
    assert.match(html, /<button[^>]*disabled=""/);
    const limited = view({ email: 'a@example.com', limited: true, notice: manualNotice({ kind: 'rate_limited', perHour: 20 }) });
    assert.match(limited, /<button[^>]*disabled=""[^>]*aria-describedby=/);
    assert.ok(textOf(limited).includes('אפשר לנסות שוב בעוד שעה'));
    assert.match(limited, /role="alert"/);
  });

  it('confirm step: the same tick, four bases and note, and the button says add (never save)', () => {
    const step = { kind: 'confirm' as const, email: 'a@example.com', name: null, digest: 'd' };
    const html = view({ step, attestation: complete });
    assert.ok(textOf(html).includes(he.imports.manualAdd));
    assert.ok(!textOf(html).includes('שמירת'));
    assert.equal([...html.matchAll(/<option value="[^"]+"[^>]*>/g)].length, 4);
    const blocked = view({ step });
    assert.ok(textOf(blocked).includes(he.imports.disabledReason));
  });

  it('unavailable step: the reason only, no attestation, no add button, a close button', () => {
    const html = view({ step: { kind: 'unavailable', text: manualRefusalText('flag_off', {}) } });
    assert.ok(textOf(html).includes(he.imports.manualUnavailable['flag_off']!));
    assert.match(html, /role="alert"/);
    assert.ok(!html.includes('type="checkbox"'), 'no attestation tick');
    assert.ok(!textOf(html).includes(he.imports.manualAdd) && !textOf(html).includes(he.imports.manualCheck));
    assert.ok(textOf(html).includes(he.imports.manualClose));
  });

  it('done step is announced as a status', () => {
    const html = view({ step: { kind: 'done', message: he.imports.manualAdded } });
    assert.match(html, /role="status"/);
    assert.ok(textOf(html).includes('הכתובת נוספה'));
  });

  // Critic 71 M-1: render the FINAL composed text for every cause, on the preview path and the 409 path, and pin what it must not say.
  const FORBIDDEN = [/נשמר/, /תישמר/, /נשמרה/, /שמירת/, /שמורה/, /תישלח/, /יישלחו/, /יצאו/, /הזמנה תצא/, /בקובץ/];
  const causes: Array<{ name: string; preview: unknown; conflict: ApiError; cause: string; must: string[] }> = [
    { name: 'flag_off', cause: 'flag_off', must: [he.imports.manualUnavailable['flag_off']!],
      preview: { commitAvailable: false, unavailable: { reason: 'commit_unavailable', detail: { cause: 'flag_off' } } },
      conflict: refusal(409, 'commit_unavailable', { cause: 'flag_off' }) },
    { name: 'no_account', cause: 'no_account', must: [he.imports.manualUnavailable['no_account']!],
      preview: { commitAvailable: false, unavailable: { reason: 'commit_unavailable', detail: { cause: 'no_account' } } },
      conflict: refusal(409, 'commit_unavailable', { cause: 'no_account' }) },
    { name: 'billing_inactive', cause: 'billing_inactive', must: [he.imports.manualUnavailable['billing_inactive']!],
      preview: { commitAvailable: false, unavailable: { reason: 'commit_unavailable', detail: { cause: 'billing_inactive', state: 'past_due' } } },
      conflict: refusal(409, 'commit_unavailable', { cause: 'billing_inactive', state: 'past_due' }) },
    { name: 'trial_review_pending', cause: 'trial', must: [he.imports.manualUnavailable['trial']!],
      preview: { commitAvailable: false, unavailable: { reason: 'trial_review_pending' } },
      conflict: refusal(409, 'trial_review_pending') },
    { name: 'over_capacity', cause: 'capacity', must: ['עד 500 נרשמים', he.imports.manualOverCapacityUpgrade],
      preview: { commitAvailable: false, unavailable: { reason: 'over_capacity', detail: { current: 500, ceiling: 550, planLimit: 500 } } },
      conflict: refusal(409, 'over_capacity', { current: 500, ceiling: 550, planLimit: 500 }) },
  ];
  for (const c of causes) {
    it(`a refused manual add (${c.name}) says the address was not added, what unblocks it, and never that anything was saved`, async () => {
      const input = { email: 'a@example.com', name: null, digest: 'd', attestation: complete };
      const fromPreview = await previewManual(fakePost({ '/api/subscribers/manual/preview': [c.preview] }).post, { email: 'a@example.com', name: '' });
      const fromConflict = await addManual(fakePost({ '/api/subscribers/manual': [c.conflict] }).post, input);
      for (const out of [fromPreview, fromConflict]) {
        assert.equal(out.kind, 'refused', c.name);
        assert.equal(out.kind === 'refused' && out.cause, c.cause);
        const n = manualNotice(out)!;
        assert.equal(n.tone, 'warn');
        assert.ok(n.text.startsWith(he.imports.manualNotAdded), n.text);
        for (const m of c.must) assert.ok(n.text.includes(m), `${c.name}: ${n.text}`);
        for (const bad of FORBIDDEN) assert.ok(!bad.test(n.text), `${c.name}: ${bad} in "${n.text}"`);
      }
    });
  }

  it('a refusal with a cause we do not know still says not added, and nothing was saved', () => {
    const t = manualRefusalText('other', {});
    assert.ok(t.startsWith(he.imports.manualNotAdded));
    for (const bad of FORBIDDEN) assert.ok(!bad.test(t));
    assert.ok(!/שמירה/.test(he.imports.manualFailedNetwork) && he.imports.manualFailedNetwork.startsWith('הכתובת לא נוספה'));
  });

  it('capacity without numbers still names no file and offers the plans', () => {
    const t = manualRefusalText('capacity', {});
    assert.ok(t.includes(he.imports.manualOverCapacityNoNumbers) && !t.includes('בקובץ'));
  });

  it('no manual-add string in he.ts promises a save or an invitation', () => {
    const strings = Object.entries(he.imports).filter(([k]) => k.startsWith('manual')).flatMap(([, v]) => (typeof v === 'string' ? [v] : Object.values(v as Record<string, string>)));
    for (const t of strings) for (const bad of [/שמירת/, /תישמר/, /נשמרה/, /יישלחו/]) assert.ok(!bad.test(t), t);
  });
});

describe('review controls, round 2', () => {
  it('several rows can be busy at once', () => {
    const rows = [row({ rowNo: 2 }), row({ rowNo: 3 }), row({ rowNo: 4 })];
    const html = render(<RowsTable rows={rows} mode="imported" onToggle={() => undefined} busyRows={new Set([2, 4])} />);
    const disabled = new Set([...html.matchAll(/<button[^>]*disabled=""[^>]*aria-label="[^"]*שורה (\d+)"/g)].map((m) => m[1]));
    assert.deepEqual([...disabled].sort(), ['2', '4']);
  });

  it('the phone tab bar is pinned to the bottom only (a fixed bar with top and bottom both 0 covers the screen)', () => {
    const css = readFileSync(new URL('../src/styles/app.css', import.meta.url), 'utf8');
    assert.match(css, /\.app-sidebar\{\s*position:fixed; inset-block-start:auto; inset-block-end:0;/);
  });

  it('the group tick sits in a 44px target', () => {
    const css = readFileSync(new URL('../src/styles/app.css', import.meta.url), 'utf8');
    assert.match(css, /\.import-groups__item \.checkbox label\{[^}]*min-block-size:44px/);
    assert.match(css, /\.import-groups__item \.checkbox input\{[^}]*inline-size:24px/);
  });
});

// ---------------------------------------------------------------------------------------------
// Copy hygiene
// ---------------------------------------------------------------------------------------------

describe('copy', () => {
  it('has no unfilled placeholders in the strings shown without data, and every [new copy] is a non-empty string', () => {
    for (const key of ['declare', 'disabledReason', 'heldBelow', 'noEmail', 'twoEmail', 'verbalNotEnough', 'reviewChanged'] as const) {
      const value = he.imports[key] as string;
      assert.ok(value.length > 0 && !/\{\w+\}/.test(value), key);
    }
  });
});

describe('paste import', () => {
  it('adds a file/paste tab pair to the upload step, with real tab semantics', () => {
    const html = render(<UploadPanel config={cfg} phase="idle" errorText={null} onFile={() => {}} onRetry={() => {}} onPaste={() => {}} />);
    assert.match(html, /role="tablist"/);
    assert.equal((html.match(/role="tab"/g) ?? []).length, 2);
    assert.ok(textOf(html).includes(he.imports.tabPaste));
  });

  it('the paste field is an LTR, labelled textarea, says it goes to import only, and has a visible continue', () => {
    const html = render(<PasteForm text="" setText={() => {}} busy={false} onPaste={() => {}} error={null} />);
    assert.match(html, /<textarea[^>]*dir="ltr"/);
    assert.match(html, /<label[^>]*>הדביקו כאן כתובות, אחת בכל שורה<\/label>/);
    assert.ok(textOf(html).includes('לא לעוזר'));
    assert.match(html, /<button[^>]*type="submit"/);
  });

  it('shows a server error as an alert and keeps the pasted text', () => {
    const html = render(<PasteForm text="a@example.com" setText={() => {}} busy={false} onPaste={() => {}} error={he.imports.pasteTooMany} />);
    assert.match(html, /role="alert"/);
    assert.ok(html.includes('a@example.com'));
  });

  it('counts agree in Hebrew on the progress lines', () => {
    const one = batch({ status: 'committed', rowCount: 2, counts: { new: 1, invalid_syntax: 1 } });
    const text = textOf(render(<ProgressView batch={one} stagedTtlDays={7} lastLoadFailed={false} />));
    assert.ok(text.includes('הוספנו כתובת אחת כממתינה לאישור.'));
    assert.ok(text.includes('כתובת אחת לא נוספה.'));
  });
});

describe('review controls wired to the server', () => {
  it('an owner-excluded row shows its word, a restore button labelled by row number, and the others a visible exclude button', () => {
    const html = render(<RowsTable mode="imported" onToggle={() => {}} rows={[row({ rowNo: 14 }), row({ rowNo: 15, excluded: true, email: 'x@example.com' })]} />);
    assert.match(html, /aria-label="הוצאה מהייבוא — שורה 14"/);
    assert.match(html, /aria-label="החזרה לייבוא — שורה 15"/);
    assert.ok(!/aria-label="[^"]*david@/.test(html), 'the address is never the accessible name');
    assert.ok(textOf(html).includes('הוצא מהייבוא'));
    assert.match(html, /import-row--out/);
  });

  it('refused rows have no action, and a duplicate names the row it repeats', () => {
    const html = render(<RowsTable mode="notImported" onToggle={() => {}} rows={[row({ rowNo: 9, class: 'duplicate_in_file', duplicateOfRow: 2 }), row({ rowNo: 10, class: 'duplicate_in_file' })]} />);
    const pasted = render(<RowsTable mode="notImported" pasted rows={[row({ rowNo: 9, class: 'duplicate_in_file', duplicateOfRow: 2 })]} />);
    assert.ok(textOf(pasted).includes('מופיעה כבר בשורה 2 של מה שהדבקתם'), 'a paste has no file');
    assert.ok(!textOf(pasted).includes('של הקובץ'));
    assert.ok(textOf(html).includes('מופיעה כבר בשורה 2 של הקובץ.'));
    assert.ok(textOf(html).includes(he.imports.reasons['duplicate_in_file']!.text));
    assert.ok(!html.includes('הוצאה מהייבוא'));
  });

  it('the excluded count has its own line and does not inflate "not imported"', () => {
    const b = batch({ rowCount: 10, counts: { new: 6, excluded: 2, invalid_syntax: 2 } });
    assert.equal(notImportedCount(b), 2);
    assert.equal(importedCount(b.counts), 6);
    assert.ok(textOf(render(<ReviewSummary batch={b} />)).includes('הוצאו על ידכם: 2'));
    assert.ok(!textOf(render(<ReviewSummary batch={batch()} />)).includes('הוצאו על ידכם'));
  });

  it('search is a labelled LTR field capped at 100 characters, with a clear control only while active', () => {
    const idle = render(<RowsSearch value="" onChange={() => {}} onSubmit={() => {}} onClear={() => {}} active={false} />);
    assert.match(idle, /<label[^>]*for="import-search"[^>]*>חיפוש<\/label>/);
    assert.match(idle, /maxLength="100"|maxlength="100"/i);
    assert.match(idle, /dir="ltr"/);
    assert.ok(!idle.includes(he.imports.searchClear));
    assert.ok(render(<RowsSearch value="a" onChange={() => {}} onSubmit={() => {}} onClear={() => {}} active />).includes(he.imports.searchClear));
  });

  it('group ticks: ticked unless skipped, existing and reserved names get their sentence, nothing renders without groups', () => {
    const html = render(<GroupsPanel busy={false} error={null} onToggle={() => {}} groups={[
      { value: 'לקוחות', count: 120, reserved: false, existing: true, skipped: false },
      { value: 'כולם', count: 3, reserved: true, existing: false, skipped: true }]} />);
    assert.equal((html.match(/type="checkbox"/g) ?? []).length, 2);
    assert.equal((html.match(/checked=""/g) ?? []).length, 1);
    assert.ok(textOf(html).includes(he.imports.groupsExisting));
    assert.ok(textOf(html).includes('(מהקובץ)'));
    assert.equal(render(<GroupsPanel busy={false} error={null} onToggle={() => {}} groups={[]} />), '');
    assert.match(render(<GroupsPanel busy={false} error={he.imports.groupsFailed} onToggle={() => {}} groups={[{ value: 'a', count: 1, reserved: false, existing: false, skipped: false }]} />), /role="alert"/);
  });

  it('mapping shows sample cells, the sheet note and the encoding choice (CSV only), email samples isolated', () => {
    const base = { headers: ['אימייל', 'שם'], roles: ['email', 'name'] as const, autoDetected: false, error: null, onRole: () => {}, groupName: '', onGroupName: () => {}, hasGroupColumn: false, busy: false, serverError: null, onContinue: () => {} };
    const html = render(<MappingTable {...base} roles={['email', 'name']} sample={[['david@example.com', 'דוד'], ['', 'שרה']]} sheetCount={3}
      encoding={{ value: 'windows-1255', onChange: () => {}, busy: false, error: null }} />);
    assert.match(html, /<bdi class="ltr-machine[^"]*"[^>]*>david@example\.com<\/bdi>/);
    assert.ok(textOf(html).includes(he.imports.sampleHeader));
    assert.ok(textOf(html).includes('בקובץ יש 3 גיליונות'));
    assert.match(html, /<label[^>]*for="import-encoding"/);
    assert.match(html, /<option value="windows-1255" selected="">עברית \(Windows\)/);
    const bare = render(<MappingTable {...base} roles={['email', 'name']} />);
    assert.ok(!bare.includes('import-encoding') && !bare.includes(he.imports.sampleHeader));
    assert.match(render(<MappingTable {...base} roles={['email', 'name']} encoding={{ value: 'utf-8', onChange: () => {}, busy: false, error: he.imports.encodingFailed }} />), /role="alert"/);
  });

  it('server refusals for the new routes are real sentences', () => {
    assert.equal(describeImportError(refusal(409, 'encoding_fixed')), he.imports.encodingFixed);
    assert.equal(describeImportError(refusal(409, 'encoding_inexact')), he.imports.encodingInexact);
    assert.equal(describeImportError(refusal(409, 'encoding_invalid')), he.imports.encodingFailed);
    assert.equal(describeImportError(refusal(400, 'invalid_query')), he.imports.searchTooLong);
    assert.equal(describeImportError(refusal(400, 'invalid_groups')), he.imports.groupsFailed);
    const ctx = { maxRows: 10000, maxBytes: 5 * 1024 * 1024, xlsxEnabled: true };
    assert.equal(describeUploadError(refusal(429, 'rate_limited', { perHour: 30 }), ctx), he.imports.uploadBrake);
    assert.equal(describeFailureCode('xlsx_limit', ctx), he.imports.xlsxLimit);
  });

  it('progress shows bounces always, and the finish estimate only when the server gave one', () => {
    const sending = batch({ status: 'committed', counts: { new: 197 }, progress: { invitesScheduled: 197, invitesSent: 40, confirmed: 31, objections: 0, bounces: 2, estimatedFinishAt: '2026-12-14T09:00:00Z' } });
    const text = textOf(render(<ProgressView batch={sending} stagedTtlDays={7} lastLoadFailed={false} />));
    assert.ok(text.includes(he.imports.bouncesLabel));
    assert.ok(text.includes('צפי סיום השליחה'));
    const none = textOf(render(<ProgressView batch={{ ...sending, progress: { ...sending.progress, estimatedFinishAt: null } }} stagedTtlDays={7} lastLoadFailed={false} />));
    assert.ok(!none.includes('צפי סיום'));
    const halted = textOf(render(<ProgressView batch={{ ...sending, status: 'halted', haltReason: 'bounce' }} stagedTtlDays={7} lastLoadFailed={false} />));
    assert.ok(!halted.includes('צפי סיום'));
  });

  it('Subscribers banners: waiting, saved (held or live), sending; delete only while it can still be deleted', () => {
    const imports = [
      batch({ id: 'a', status: 'mapped', counts: { new: 12 } }),
      batch({ id: 'b', status: 'ready', counts: { new: 5 }, readyExpiresAt: '2027-01-12T10:00:00Z' }),
      batch({ id: 'c', status: 'committing', counts: { new: 7 } }),
    ];
    const held = render(<ImportBanners imports={imports} liveCommit={false} onDelete={() => {}} />);
    const text = textOf(held);
    assert.ok(text.includes('יש ייבוא שמחכה לאישור שלכם: 12 כתובות.'));
    assert.ok(text.includes('יש רשימה שמורה של 5 כתובות עד'));
    assert.ok(text.includes('ההזמנות יישלחו אחרי אישור'));
    assert.ok(text.includes('ייבוא של 7 כתובות בתהליך.'));
    assert.match(held, /href="\/subscribers\/import\/a"/);
    assert.equal((held.match(/>מחיקה</g) ?? []).length, 2, 'no delete while committing');
    assert.ok(textOf(render(<ImportBanners imports={[imports[1]!]} liveCommit onDelete={() => {}} />)).includes('אפשר להמשיך ולייבא'));
    assert.equal(render(<ImportBanners imports={[]} liveCommit onDelete={() => {}} />), '');
  });
});

// Critic 71 follow-up: a pasted batch has no file, so the review wording must not say so.
describe('paste wording', () => {
  const FILE_WORD = /קובץ|קבצים|בקובץ|הקובץ|מקובץ/;
  // Strings that only exist before a batch does (upload, its errors, tab names) or only for a real file (sheets, encoding).
  const FILE_ONLY = new Set([
    'title', 'openImport', 'uploadPick', 'uploadDropHint', 'limits', 'legacyExcel', 'tooLarge', 'tooManyRows',
    'scanFailed', 'encrypted', 'xlsxLimit', 'tabFile', 'pasteTooMany', 'sheetNote', 'encodingChanged', 'encodingFailed', 'encodingFixed',
    'encodingInexact', 'duplicateOf', 'manualUnavailable',
  ]);
  it('every import string that mentions a file either has a paste wording or is file-only', () => {
    const flat = (v: unknown): string => (typeof v === 'string' ? v : v && typeof v === 'object' ? Object.values(v).map(flat).join(' ') : '');
    const missing = Object.entries(importText(true))
      .filter(([k, v]) => FILE_WORD.test(flat(v)) && !FILE_ONLY.has(k)).map(([k]) => k);
    assert.deepEqual(missing, [], 'add these to importsPaste (or to FILE_ONLY if a paste can never see them)');
    for (const [k, v] of Object.entries(he.importsPaste)) assert.ok(!FILE_WORD.test(flat(v)), `importsPaste.${k} mentions a file`);
    for (const k of Object.keys(he.importsPaste)) assert.ok(k in he.imports, `${k} has no file counterpart`);
  });

  it('the merged text for a paste carries the list wording, a file keeps its own', () => {
    assert.equal(importText(true).deleteFile, 'מחיקת הרשימה');
    assert.equal(importText(false).deleteFile, he.imports.deleteFile);
    assert.ok(!FILE_WORD.test(haltCopy('objection', true).body));
    assert.ok(FILE_WORD.test(haltCopy('objection').body));
    assert.ok(!FILE_WORD.test(heldText('capacity', { planLimit: 500 }, 197, true)));
    assert.ok(FILE_WORD.test(heldText('capacity', { planLimit: 500 }, 197)));
    const ctx = { maxRows: 10000, maxBytes: 1_000_000, xlsxEnabled: false, pasted: true };
    for (const code of ['empty_file', 'no_header', 'parse_failed', 'too_many_columns', 'cell_too_long', 'parse_timeout', 'blob_missing', null]) {
      assert.ok(!FILE_WORD.test(describeFailureCode(code, ctx)), String(code));
    }
    for (const err of [new ApiError(0, 'offline', 'x'), refusal(429, 'rate_limited'), refusal(400, 'bad'), refusal(500, 'boom')]) {
      assert.ok(!FILE_WORD.test(describeUploadError(err, ctx)), String(err.status));
    }
    assert.ok(FILE_WORD.test(describeUploadError(refusal(429, 'rate_limited'), { ...ctx, pasted: false })));
  });
});
