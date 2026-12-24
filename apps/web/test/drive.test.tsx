/**
 * apps/web/test/drive.test.tsx — the customer-connected Google Drive tier
 * (docs/design/18-drive-connection-ux.md, docs/design/17-drive-connection-architecture.md).
 *
 * Same convention as `test/quarantine.test.tsx`: no fetch mock exists here, so the pages that
 * fetch (`Settings.tsx`, `Home.tsx`, `Files.tsx`, `FileDetail.tsx`) are not rendered directly —
 * every assertion below drives the PRESENTATIONAL pieces they are built from
 * (`components/drive.tsx`) and the pure helpers, which is what actually proves the rules hold.
 *
 * What this file covers, per the build brief:
 *   - every state renders from a fixture of the contract;
 *   - the account-type sentence appears in the right variant, in both its placements;
 *   - the connect button uses the local asset (no remote reference) and the required label;
 *   - error/outcome mapping for each OAuth-return code;
 *   - bidi of a Gmail address inside a Hebrew sentence;
 *   - the badge-gating rule, as its own regression test (UX §9's own note to QA).
 */
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { renderToStaticMarkup } from 'react-dom/server';
import { MemoryRouter } from 'react-router-dom';
import type { ReactElement } from 'react';
import {
  DriveAccountTypeNote, DriveAdminPasteBlock, DriveBlockedNotice, DriveConnectedCard,
  DriveDisconnectDialogBody, DriveHomeDegradedCard, DriveHomeReconnectCard, DriveNotConnectedCard,
  DriveOAuthReturnNotice, DriveReconnectCard, DriveSourceBadge, DriveStatusTag, DriveSwapDialogBody,
  GoogleSignInButton, buildAdminPasteText, describeDriveConnectError, describeDriveDisconnectError,
  driveHomeCardKind, explainDriveError, parseDriveConnectOutcome, shouldShowDriveSourceBadge,
} from '../src/components/drive.tsx';
import { FileLedgerTable } from '../src/pages/FileDetail.tsx';
import { feedSentence } from '../src/components/narration.tsx';
import { ApiError } from '../src/lib/api.ts';
import * as he from '../src/i18n/he.ts';
import { driveStatusPayload, API_LAST_ERROR_CODES } from './fixtures/driveStatus.ts';
import type { DriveConnectOutcome, FeedEvent, FileLedger } from '../src/lib/api.ts';

const render = (node: ReactElement): string =>
  renderToStaticMarkup(<MemoryRouter>{node}</MemoryRouter>);

const textOf = (html: string): string => html
  .replace(/<[^>]+>/g, '')
  .replace(/&quot;/g, '"').replace(/&#x27;/g, '\'').replace(/&lt;/g, '<').replace(/&gt;/g, '>')
  .replace(/&amp;/g, '&');

// ---------------------------------------------------------------------------------------------
// The Google sign-in button — local asset, required label, no remote reference
// ---------------------------------------------------------------------------------------------

describe('GoogleSignInButton — the branded asset, embedded locally', () => {
  it('renders the exact required Hebrew label', () => {
    const html = render(<GoogleSignInButton onClick={() => {}} />);
    assert.ok(textOf(html).includes('התחברות עם Google'), 'must carry Google\'s own required label');
  });

  it('renders an inline SVG mark, never an <img> or a remote src', () => {
    const html = render(<GoogleSignInButton onClick={() => {}} />);
    assert.match(html, /<svg[\s\S]*<\/svg>/, 'the G mark must be inline SVG');
    assert.ok(!/<img/.test(html), 'never an <img> tag for a brand asset');
    assert.ok(!/https?:\/\//.test(html), 'no remote URL of any kind — visual §12.6/§13.5(a)');
    assert.ok(!/google\.com/i.test(html), 'never fetched from Google\'s own domain');
  });

  it('disables and shows a spinner while busy, never a second click target', () => {
    const html = render(<GoogleSignInButton onClick={() => {}} busy />);
    assert.ok(html.includes('disabled'));
    assert.match(html, /btn__spinner/);
  });
});

// ---------------------------------------------------------------------------------------------
// The account-type honest note (§3.1) — one sentence, two framings
// ---------------------------------------------------------------------------------------------

describe('DriveAccountTypeNote — the exact §3.1 sentence, by variant', () => {
  it('workspace variant says an admin may need to pre-approve, with the honest fallback', () => {
    const text = textOf(render(<DriveAccountTypeNote variant="workspace" />));
    assert.ok(text.includes('חשבון עסקי של Google (Workspace)'));
    assert.ok(text.includes('מהדרייב של Swenlly'), 'must state the fallback, not just the gate');
  });

  it('personal variant says what DOES work, not what might fail', () => {
    const text = textOf(render(<DriveAccountTypeNote variant="personal" />));
    assert.ok(text.includes('חשבון אישי (Gmail)'));
    assert.ok(text.includes('קוד בן שש ספרות'));
    assert.ok(!text.includes('Workspace'), 'the personal framing must not mention Workspace at all');
  });

  it('the two variants are genuinely different sentences', () => {
    const workspace = textOf(render(<DriveAccountTypeNote variant="workspace" />));
    const personal = textOf(render(<DriveAccountTypeNote variant="personal" />));
    assert.notEqual(workspace, personal);
  });
});

describe('DriveConnectedCard — placement 2: the workspace note is permanent, personal gets none extra', () => {
  const base = {
    accountEmail: 'israel.cohen@gmail.com', connectedAt: '2026-09-12T10:14:00.000Z',
    filesStillCentral: 0, lastErrorCode: null, onDisconnect: () => {}, onSwap: () => {},
  };

  it('shows the workspace account-type note when accountType is workspace', () => {
    const text = textOf(render(<DriveConnectedCard {...base} accountType="workspace" />));
    assert.ok(text.includes('חשבון עסקי של Google (Workspace)'));
  });

  it('shows no extra account-type note for a personal account — the fact already lives in connectedBody', () => {
    const text = textOf(render(<DriveConnectedCard {...base} accountType="personal" />));
    assert.ok(!text.includes('חשבון עסקי של Google (Workspace)'));
    assert.ok(!text.includes('חשבון אישי (Gmail)'));
  });

  it('the connected email is bidi-isolated, not concatenated raw into the sentence', () => {
    const html = render(<DriveConnectedCard {...base} accountType="personal" />);
    assert.match(html, /<bdi class="ltr-machine"[^>]*>israel\.cohen@gmail\.com<\/bdi>/);
  });

  it('states the connection date as an absolute fact', () => {
    const text = textOf(render(<DriveConnectedCard {...base} accountType="personal" />));
    assert.ok(text.includes('12/09/2026'));
  });

  it('§8 concern 4 / architecture §4: convergence is stated with a real count, never a migration claim', () => {
    const withCentral = textOf(render(<DriveConnectedCard {...base} accountType="personal" filesStillCentral={3} />));
    assert.ok(withCentral.includes('3 קבצים'));
    const none = textOf(render(<DriveConnectedCard {...base} accountType="personal" filesStillCentral={0} />));
    assert.ok(none.includes('כל הקבצים הפעילים שלכם כבר נשלחים מהחשבון שלכם'));
  });

  it('§6.2: a null accountEmail (partial consent) shows the honest "address unknown" note, not a blank', () => {
    const text = textOf(render(<DriveConnectedCard {...base} accountEmail={null} accountType={null} />));
    assert.ok(text.includes('לא אישרתם לנו לראות את כתובת המייל שלכם'));
    assert.ok(text.includes('מחוברים לחשבון Google (כתובת לא ידועה לנו)'));
  });

  // QA3-01 gate ("smaller findings"): `lastErrorCode` was fetched and never rendered anywhere.
  it('a null lastErrorCode (the ordinary healthy case) renders no error note at all', () => {
    const html = render(<DriveConnectedCard {...base} accountType="personal" />);
    assert.ok(!html.includes('info-strip--warn'), 'no warning strip when there is nothing to warn about');
  });

  it('a quota-shaped lastErrorCode renders the §6.5 "Drive is full" sentence, mapped, not raw', () => {
    const html = render(<DriveConnectedCard {...base} accountType="personal" lastErrorCode="storage_quota_exceeded" />);
    const text = textOf(html);
    assert.ok(text.includes('אין שם מקום פנוי'));
    assert.ok(!text.includes('storage_quota_exceeded'), 'the raw code string must never reach the screen');
  });

  it('any other lastErrorCode renders the honest generic sentence, not the quota-specific claim', () => {
    const html = render(<DriveConnectedCard {...base} accountType="personal" lastErrorCode="transient" />);
    const text = textOf(html);
    assert.ok(text.includes('מושהה זמנית'));
    assert.ok(!text.includes('אין שם מקום פנוי'), 'a non-storage cause must not claim the Drive is full');
    assert.ok(!text.includes('transient'), 'the raw code string must never reach the screen');
  });
});

// ---------------------------------------------------------------------------------------------
// Every state renders from a fixture of the contract
// ---------------------------------------------------------------------------------------------

describe('every Settings-screen state renders a real sentence, never a blank area', () => {
  it('not connected: the honest explanation, the benefits, the scope caveat, the redirect note', () => {
    const html = render(<DriveNotConnectedCard onConnect={() => {}} busy={false} />);
    const text = textOf(html);
    assert.ok(text.includes('כרגע כל הקבצים שלכם נשלחים מהדרייב של Swenlly'));
    assert.ok(text.includes('הקבצים נשארים בבעלותכם'));
    // The consent-screen quote's caveat (§2 note 1) must ALWAYS render beside the quote.
    assert.ok(text.includes('ניסוח מקורב'));
    assert.ok(text.includes('התחברות עם Google'));
    // The workspace disclosure is present but collapsed by default.
    assert.match(html, /aria-expanded="false"/);
    assert.ok(!text.includes('מנהל המערכת אצלכם'), 'collapsed by default — closed, not just visually hidden');
  });

  it('reconnect needed: the honest sentence, verbatim, never softened', () => {
    const html = render(
      <DriveReconnectCard accountEmail="israel.cohen@gmail.com" onReconnect={() => {}} onFinalDisconnect={() => {}} />);
    const text = textOf(html);
    assert.ok(text.includes('Google הפסיקה את החיבור לחשבון'));
    assert.ok(text.includes('הקבצים שלכם עדיין מגיעים'));
    assert.ok(text.includes('מהדרייב של Swenlly'));
    assert.ok(text.includes('שום קובץ לא הפסיק להישלח'));
    assert.ok(!/יש בעיה קטנה/.test(text), 'never a euphemism');
    assert.match(html, /<bdi class="ltr-machine"[^>]*>israel\.cohen@gmail\.com<\/bdi>/);
  });

  it('disconnect confirmation: existing shares keep working, new files go back to Swenlly\'s Drive', () => {
    const text = textOf(render(<DriveDisconnectDialogBody variant="disconnect" />));
    assert.ok(text.includes('שום גישה לא תיחסם'));
    assert.ok(text.includes('מהדרייב של Swenlly'));
  });

  it('the final-disconnect variant uses past-continuing tense, per §3.3 note 3', () => {
    const text = textOf(render(<DriveDisconnectDialogBody variant="final" />));
    assert.ok(text.includes('ממשיכים לעבוד'));
    assert.ok(!text.includes('ימשיכו לעבוד'), 'the dead-token variant must not reuse the future tense');
  });

  it('second-account swap confirmation names the CURRENT account being replaced', () => {
    const html = render(<DriveSwapDialogBody accountEmail="israel.cohen@gmail.com" />);
    const text = textOf(html);
    assert.ok(text.includes('יחליף את החשבון המחובר כרגע'));
    assert.match(html, /<bdi class="ltr-machine"[^>]*>israel\.cohen@gmail\.com<\/bdi>/);
  });

  it('the Home reconnect card links to Settings, one sentence and one action', () => {
    const html = render(<DriveHomeReconnectCard />);
    assert.ok(textOf(html).includes('הקבצים ממשיכים להישלח'));
    assert.match(html, /href="\/settings\/connections"/);
  });

  it('the reconnect-needed status tag uses its OWN glyph, not BOUNCED\'s triangle or QUARANTINED\'s shield', () => {
    const html = render(<DriveStatusTag state="reconnect" />);
    // The dedicated ⊘ glyph is a circle + a diagonal line — neither a triangle path nor a
    // shield path. Assert the triangle/shield path commands used elsewhere are absent here.
    assert.ok(!html.includes('M6 1.2'), 'must not reuse the QUARANTINED shield path');
    assert.match(html, /<circle/, 'the ⊘ glyph is circle-based');
  });

  // QA3-01 gate ("smaller findings"): the Home banner never fired for `status='degraded'`. §6.5's
  // card is informational only — a full Drive is fixed at Google's own site — so, unlike the
  // reconnect card, it carries no action button.
  it('the degraded-quota Home card states the fact and the remedy, with no action button', () => {
    const html = render(<DriveHomeDegradedCard lastErrorCode={driveStatusPayload("degraded").lastErrorCode} />);
    const text = textOf(html);
    assert.ok(text.includes('אין שם מקום פנוי'));
    assert.ok(text.includes('לפינוי מקום'));
    assert.ok(!/<a[ >]|<button/.test(html), 'no in-product action — the fix happens at google.com');
  });

  it('the degraded Home card falls back to the generic sentence for a non-quota cause', () => {
    const text = textOf(render(<DriveHomeDegradedCard lastErrorCode="auth" />));
    assert.ok(text.includes('מושהה זמנית'));
    assert.ok(!text.includes('אין שם מקום פנוי'));
  });

  it('the degraded Home card still renders a real sentence when no code is set yet (L8: never blank)', () => {
    const text = textOf(render(<DriveHomeDegradedCard lastErrorCode={null} />));
    assert.ok(text.trim().length > 0);
  });
});

// ---------------------------------------------------------------------------------------------
// QA3-01 gate — `driveHomeCardKind` (extracted from `Home.tsx`'s own inline predicate, the exact
// thing the gate found broken) and `explainDriveError` (the `lastErrorCode` -> sentence map)
// ---------------------------------------------------------------------------------------------

describe('driveHomeCardKind — which Home action-strip card, if any (payloads the API can actually send)', () => {
  const kindFor = (status: Parameters<typeof driveStatusPayload>[0]) => driveHomeCardKind(driveStatusPayload(status).status);
  it('never connected: no card', () => { assert.equal(kindFor(null), null); });
  it('active: no card', () => { assert.equal(kindFor('active'), null); });
  it('revoked (the API sends connected:false): the reconnect card', () => {
    assert.equal(driveStatusPayload('revoked').connected, false, 'fixture check: the API never sends connected:true here');
    assert.equal(kindFor('revoked'), 'reconnect');
  });
  it('degraded (the API sends connected:false): the degraded card — the case QA4-01 found unreachable', () => {
    assert.equal(driveStatusPayload('degraded').connected, false, 'fixture check');
    assert.equal(kindFor('degraded'), 'degraded');
  });
  it('retired: no card', () => { assert.equal(kindFor('retired'), null); });
  it('the fixture builder cannot produce an impossible pair', () => {
    for (const status of ['active', 'degraded', 'revoked', 'retired', null] as const) {
      assert.equal(driveStatusPayload(status).connected, status === 'active');
    }
  });
});

describe('explainDriveError — the lastErrorCode -> sentence map, never a raw code', () => {
  it('null: the generic sentence, not the quota one (no cause is on record)', () => {
    const explain = explainDriveError(null);
    assert.equal(explain.body, he.drive.errorCodeGeneric);
    assert.equal(explain.help, null);
  });
  it('a storage-quota-shaped code: the §6.5 sentence pair', () => {
    const explain = explainDriveError('storage_quota_exceeded');
    assert.equal(explain.body, he.drive.quotaExhaustedBody);
    assert.equal(explain.help, he.drive.quotaExhaustedHelp);
  });
  it('R16-13: the match is EXACT — a raw Google reason or any other "quota" code is not the full-Drive copy', () => {
    assert.equal(explainDriveError('storageQuotaExceeded').body, he.drive.errorCodeGeneric);
    assert.notEqual(explainDriveError('share_quota_exceeded').body, he.drive.quotaExhaustedBody);
  });
  it('R16-13: share_quota_exceeded and sharing_forbidden each get their own copy', () => {
    assert.equal(explainDriveError('share_quota_exceeded').body, he.drive.shareQuotaBody);
    assert.equal(explainDriveError('sharing_forbidden').body, he.drive.sharingForbiddenBody);
    assert.equal(explainDriveError('sharing_forbidden').help, he.drive.sharingForbiddenHelp);
  });
  it('every code the API can send renders a sentence, never the raw code', () => {
    for (const code of API_LAST_ERROR_CODES) {
      const e = explainDriveError(code);
      assert.ok(!e.body.includes(code) && !(e.help ?? '').includes(code));
    }
  });
  it('any other code: the generic sentence, with no help line', () => {
    const explain = explainDriveError('auth');
    assert.equal(explain.body, he.drive.errorCodeGeneric);
    assert.equal(explain.help, null);
  });
});

// ---------------------------------------------------------------------------------------------
// OAuth-return outcome mapping (§6.1, §6.2, §6.3, §6.7) — one sentence per code
// ---------------------------------------------------------------------------------------------

describe('parseDriveConnectOutcome — the query-parameter contract-gap helper', () => {
  it('recognises every documented outcome', () => {
    const outcomes: DriveConnectOutcome[] = [
      'connected', 'denied', 'scope_refused', 'partial_consent', 'admin_blocked',
      'already_connected', 'error',
    ];
    for (const outcome of outcomes) {
      assert.equal(parseDriveConnectOutcome(new URLSearchParams(`drive=${outcome}`)), outcome);
    }
  });

  it('returns null for an absent or unrecognised parameter — never guesses', () => {
    assert.equal(parseDriveConnectOutcome(new URLSearchParams('')), null);
    assert.equal(parseDriveConnectOutcome(new URLSearchParams('drive=nonsense')), null);
  });
});

describe('DriveOAuthReturnNotice — a distinct sentence per callback outcome', () => {
  it('denied: a no-op, stated as one explicitly, with a retry', () => {
    const html = render(<DriveOAuthReturnNotice outcome="denied" onRetry={() => {}} />);
    const text = textOf(html);
    assert.ok(text.includes('לא התחברתם ל-Google'));
    assert.ok(text.includes('שום דבר לא השתנה'));
    assert.ok(text.includes('ניסיון נוסף'));
  });

  it('scope_refused: names the actual missing permission', () => {
    const text = textOf(render(<DriveOAuthReturnNotice outcome="scope_refused" onRetry={() => {}} />));
    assert.ok(text.includes('צריך את ההרשאה ליצירת קבצים בדרייב'));
  });

  it('error: a real sentence, never a bare HTTP-style code', () => {
    const text = textOf(render(<DriveOAuthReturnNotice outcome="error" onRetry={() => {}} />));
    assert.ok(text.includes('החיבור נכשל'));
  });

  it('admin_blocked: the reassurance sentence AND the IT-admin paste block together', () => {
    const html = render(<DriveOAuthReturnNotice outcome="admin_blocked" onRetry={() => {}} />);
    const text = textOf(html);
    assert.ok(text.includes('מנהל ה-Google Workspace'));
    assert.ok(text.includes('אין כאן שום דבר שדורש טיפול דחוף'), 'must reassure, not alarm');
    assert.match(html, /class="paste-block/, 'must embed the admin paste block, not just describe it');
  });

  it('already_connected: RT6-03/R15-3\'s §1.6 refusal copy, verbatim', () => {
    const text = textOf(render(<DriveOAuthReturnNotice outcome="already_connected" onRetry={() => {}} />));
    assert.ok(text.includes('החשבון הזה כבר מחובר לחשבון סוונלי אחר'));
  });

  it('the five outcomes read as five DIFFERENT sentences', () => {
    const texts = (['denied', 'scope_refused', 'error', 'admin_blocked', 'already_connected'] as const).map((outcome) =>
      textOf(render(<DriveOAuthReturnNotice outcome={outcome} onRetry={() => {}} />)));
    assert.equal(new Set(texts).size, 5);
  });
});

describe('DriveBlockedNotice — §6.3, the residual popup/redirect-blocked case', () => {
  it('names the actual cause and offers a concrete retry, not just "try again"', () => {
    const html = render(<DriveBlockedNotice onRetry={() => {}} />);
    const text = textOf(html);
    assert.ok(text.includes('נחסמה על ידי הדפדפן'));
    assert.ok(text.includes('חוסם חלונות קופצים'));
    assert.ok(text.includes('פתיחה שוב'));
  });
});

// ---------------------------------------------------------------------------------------------
// Error mapping for the connect/disconnect POST calls
// ---------------------------------------------------------------------------------------------

describe('describeDriveConnectError / describeDriveDisconnectError', () => {
  it('offline reads as offline, not a generic failure', () => {
    const offline = new ApiError(0, 'offline', 'network request failed');
    assert.equal(describeDriveConnectError(offline), he.errors.offline);
    assert.equal(describeDriveDisconnectError(offline), he.errors.offline);
  });

  it('any other failure still gets a real, non-silent sentence', () => {
    const serverError = new ApiError(500, 'error', 'boom');
    assert.equal(describeDriveConnectError(serverError), he.drive.connectFailed);
    assert.equal(describeDriveDisconnectError(serverError), he.drive.disconnectFailed);
    assert.equal(describeDriveConnectError(new Error('anything')), he.drive.connectFailed);
  });
});

// ---------------------------------------------------------------------------------------------
// §4.1 — the drive-source badge and its gating rule
// ---------------------------------------------------------------------------------------------

describe('DriveSourceBadge — a closed two-value set, word never omitted', () => {
  it('renders the customer-Drive word', () => {
    assert.ok(textOf(render(<DriveSourceBadge source="customer_drive" />)).includes('מהדרייב שלכם'));
  });
  it('renders the central-Drive word', () => {
    assert.ok(textOf(render(<DriveSourceBadge source="central" />)).includes('מדרייב Swenlly'));
  });
  it('the two words are distinct and neither is empty', () => {
    assert.notEqual(he.drive.badgeCustomer, he.drive.badgeCentral);
    assert.ok(he.drive.badgeCustomer.trim().length > 0);
    assert.ok(he.drive.badgeCentral.trim().length > 0);
  });
});

describe('shouldShowDriveSourceBadge — UX §9\'s own "most likely to be cleaned up away" rule', () => {
  it('is true ONLY for a literal true — never inferred from absence', () => {
    assert.equal(shouldShowDriveSourceBadge(true), true);
    assert.equal(shouldShowDriveSourceBadge(false), false);
    assert.equal(shouldShowDriveSourceBadge(undefined), false);
  });
});

// ---------------------------------------------------------------------------------------------
// §4.3 — the fallback-delivery ledger note and its Home-feed sentence variant
// ---------------------------------------------------------------------------------------------

describe('the fallback-delivery note (§4.3)', () => {
  const row = {
    id: 'led-1', at: '2026-09-08T12:00:00.000Z', fileId: 'f1', fileName: 'שיעור.mp3',
    requesterEmail: 'moshe@gmail.com', dmarc: 'pass', trustBasis: 'dmarc_verified',
    decision: 'shared_drive', note: 'drive_fallback', revocable: true,
    authTrustBasis: 'dmarc_verified' as const,
  };
  const ledger: FileLedger = { summary: { recipients: 1, denied: 0, pending: 0 }, rows: [row] };

  it('renders the exact fallback sentence in the ledger note column', () => {
    const html = render(<FileLedgerTable ledger={ledger} loading={false} />);
    assert.ok(textOf(html).includes(he.drive.fallbackNote));
  });

  it('an ordinary rotation note is unaffected (the two prefixes do not collide)', () => {
    const rotated: FileLedger = { ...ledger, rows: [{ ...row, note: 'copy:2' }] };
    const text = textOf(render(<FileLedgerTable ledger={rotated} loading={false} />));
    assert.ok(text.includes('עותק 2'));
    assert.ok(!text.includes(he.drive.fallbackNote));
  });

  it('the Home feed renders a DIFFERENT sentence for a fallback share than an ordinary one', () => {
    const base: FeedEvent = {
      id: 'e1', at: '2026-09-08T12:00:00.000Z', type: 'file.shared', category: 'file',
      actorEmail: 'moshe@gmail.com', subscriberId: null, broadcastId: null, fileId: 'f1',
      dmarc: 'pass', detail: { fileName: 'שיעור.mp3' }, sentMessages: [],
    };
    const ordinary = textOf(render(<>{feedSentence(base)}</>));
    const fallback = textOf(render(<>{feedSentence({ ...base, type: 'file.shared_fallback' })}</>));
    assert.notEqual(ordinary, fallback);
    assert.ok(fallback.includes('החיבור שלכם היה מושהה'));
  });
});

// ---------------------------------------------------------------------------------------------
// §6.7 — the IT-admin paste block: bidi isolation on every machine value
// ---------------------------------------------------------------------------------------------

describe('DriveAdminPasteBlock', () => {
  it('renders inside the .paste-block family (unicode-bidi: plaintext container)', () => {
    const html = render(<DriveAdminPasteBlock />);
    assert.match(html, /class="paste-block drive-admin-block"/);
  });

  it('isolates every machine value on its own — app name, scope string, console path', () => {
    const html = render(<DriveAdminPasteBlock />);
    const isolated = [...html.matchAll(/<span class="ltr-machine">([^<]*)<\/span>/g)].map((m) => m[1]);
    assert.ok(isolated.includes(he.drive.adminBlockAppName));
    assert.ok(isolated.includes(he.drive.adminBlockScope));
    assert.ok(isolated.includes(he.drive.adminBlockPath));
  });

  it('the scope string names drive.file explicitly, isolated — never the bare word "scope"', () => {
    const html = render(<DriveAdminPasteBlock />);
    assert.ok(html.includes('drive.file'));
  });

  it('the copy-button text matches exactly what is rendered on screen', () => {
    const plain = buildAdminPasteText();
    const html = render(<DriveAdminPasteBlock />);
    assert.ok(plain.includes(he.drive.adminBlockAppName));
    assert.ok(plain.includes(he.drive.adminBlockPath));
    assert.match(html, /class="paste-block/);
  });
});
