/**
 * apps/web/src/pages/Composer.tsx — UX §2.4, the broadcast composer, write path included.
 *
 * THE LINT IS TWO-TIER, on purpose (AC-B4): `localLint()` below is the subset of the L-01…L-12
 * rule set that can be evaluated on the text alone, in the browser, for INSTANT feedback while
 * the owner is still typing (no round trip). The moment a draft exists and has been saved, the
 * SERVER's pass (`POST /api/broadcasts/:id/lint` → `filterLint.ts`, the same function the send
 * gate re-runs) becomes authoritative and replaces it in the bar — rules the client cannot see at
 * all (L-05/L-06 file blocks, L-07 attachments, L-11 tracking pixels) only ever come from there.
 * `שליחה` is gated on the SERVER result, never the local one.
 *
 * THE DRAFT LIFECYCLE. There is no id in the URL (`/broadcasts/new` only) and no "resume a draft"
 * route yet, so the composer owns its own `broadcastId` in local state: the first edit that
 * leaves both fields non-empty debounces into a `POST /api/broadcasts` (create), and every edit
 * after that debounces into a `PATCH /api/broadcasts/:id`. Each successful save re-runs the
 * server lint, because `updateDraft` itself invalidates the previous result on every edit — the
 * bar showing a stale "pass" after a change would be worse than a brief "בודקים…" (compose.ts's
 * own comment: "the whole point of AC-B4 is that the thing that goes out is the thing that was
 * checked"). A page reload before the first save loses the in-progress draft entirely; that gap
 * is a known, stated cut — see the handoff note in this phase's report.
 *
 * INSERT-FILE (§2.4 item 4) builds the STORED form of the two-button block — the filtered-
 * internet line is a `{{swenlly:file:<id>:lane:public-link}}` placeholder, never a resolved URL
 * (ADV3: "no stored row ever holds a provider URL"; `test/integration/lint-file-block.test.ts`'s
 * `storedBody` is the exact shape `buildComposerFileBlock` produces). The request address is
 * concrete and stable, so it is inserted as the real address the way `buildPasteBlock` already
 * does on the file screen.
 *
 * THE 60-SECOND CANCEL WINDOW (L9) is rendered on the broadcast page, per the design doc: "the
 * composer closes and the broadcast page shows a 60-second cancel window" — see
 * `BroadcastReport.tsx`. `sendAt` travels there as router state so the countdown starts from the
 * real value `scheduleSend` computed, not a client guess.
 */
import { useEffect, useMemo, useRef, useState } from 'react';
import { Link, useNavigate, useSearchParams } from 'react-router-dom';
import { UserText, Machine } from '../lib/bidi.tsx';
import {
  Button, EmptyState, Loading, Modal, TextArea, TextField,
} from '../components/primitives.tsx';
import { PairGrid, Pair, Tabs } from '../components/data.tsx';
import { InfoStrip, ScreenHeader, Section } from '../components/status.tsx';
import { MailPreview } from '../components/evidence.tsx';
import { LintBar, findingToLintItem, type LintItem } from '../components/narration.tsx';
import * as he from '../i18n/he.ts';
import { formatBytes, formatNumber } from '../lib/format.ts';
import {
  api, ApiError,
  type DraftBroadcast, type FileDetail, type FileSummary, type HomeData, type LintOutcome,
  type ScheduleOutcome, type SettingsView,
} from '../lib/api.ts';
import { useMe, useQuery, useToast } from '../lib/hooks.tsx';

type PreviewTab = 'filtered' | 'emailOnly' | 'plain';

/**
 * The subset of the L-01…L-12 rule set that can be evaluated on the text alone, in the browser.
 *
 * §2.4 is explicit that the lint runs client-side for instant feedback **and** server-side at
 * send time, and that the server is authoritative. This function is only the first half. Rules
 * that need the composed document's structure (L-01/L-02 images, L-05/L-06 file blocks,
 * L-07 attachments, L-11 tracking pixels) belong to the server; they are NOT silently reported as
 * passing here — once a server result exists it fully replaces this one in the bar.
 */
export function localLint(input: {
  subject: string; body: string; commercialLabel: boolean; senderIdentityLine: string;
}): LintItem[] {
  const items: LintItem[] = [];

  // L-08 — subject empty or over 70 characters.
  if (input.subject.trim() === '' || input.subject.length > 70) {
    items.push({
      id: 'L-08', severity: 'warn',
      what: 'הנושא ארוך מדי או חסר.',
      why: 'בטלפון רואים רק את ההתחלה.',
      fix: 'קצרו ל-6–8 מילים.',
    });
  }

  // L-09 — commercial labelling on, but the prefix was removed by a paste.
  if (input.commercialLabel && !input.subject.startsWith(`[${he.composer.advertisingPrefix}]`)) {
    items.push({
      id: 'L-09', severity: 'block',
      what: 'חסר הסימון "פרסומת" בנושא.',
      why: 'החוק מחייב לסמן הודעה פרסומית, ובלי הסימון אסור לשלוח.',
      fix: 'השאירו את הסימון בתחילת הנושא.',
    });
  }

  // L-10 — the mandatory identity line is missing (only reachable via a Settings misconfig).
  if (input.senderIdentityLine.trim() === '') {
    items.push({
      id: 'L-10', severity: 'block',
      what: 'חסרים פרטי הזיהוי בתחתית ההודעה.',
      why: 'אסור לשלוח דיוור פרסומי בלי לזהות את השולח ובלי דרך להסיר.',
      fix: 'השלימו בהגדרות, במקטע "זהות השולח".',
    });
  }

  // L-04 — a link whose visible text is not the URL itself.
  const markdownLink = /\[[^\]]+\]\((https?:\/\/[^)]+)\)/.exec(input.body);
  if (markdownLink) {
    items.push({
      id: 'L-04', severity: 'block',
      what: 'הקישור מוסתר מאחורי מילים.',
      why: 'אם הקישור לא נפתח, הנמען לא יידע לאן היה אמור להגיע.',
      fix: 'הדביקו את הכתובת המלאה כטקסט גלוי.',
    });
  }

  // L-03 — a bare external link. A warning, not a block: it may be the right call for the
  // filtered-internet audience, and §2.4 grades it accordingly.
  const bareLink = /https?:\/\/\S+/.exec(input.body);
  if (bareLink && !markdownLink) {
    items.push({
      id: 'L-03', severity: 'warn',
      what: `יש קישור לאתר חיצוני.`,
      why: 'אצל נמענים עם אינטרנט מסונן הקישור פשוט לא ייפתח.',
      fix: 'אם זה קובץ — העלו אותו לכאן והוסיפו אותו כקובץ; כך הוא יגיע לכולם.',
    });
  }

  return items;
}

/**
 * The STORED form of the two-button block (UX §3.1, ADV3). The filtered-internet line is a lane
 * placeholder — `domain/delivery/placeholder.ts`'s grammar — resolved by the server at send time
 * against whatever the lane registry says THEN, never a URL fixed at compose time. The request
 * address has no lane to resolve; it is the stable `+file-<token>@` address, printed as text.
 */
export function buildComposerFileBlock(file: {
  id: string; name: string; sizeBytes: number; requestAddress: string;
}): string {
  const rule = '─'.repeat(30);
  const placeholder = `{{swenlly:file:${file.id}:lane:public-link}}`;
  return [
    rule,
    `${he.files.fileLabel} ${file.name} (${formatBytes(file.sizeBytes)})`,
    '',
    he.files.audienceFiltered,
    `  ${placeholder}`,
    '',
    he.files.audienceEmailOnly,
    `  ${he.files.replyInstruction}`,
    `  ${he.files.orSendBlank}`,
    `  ${file.requestAddress}`,
    rule,
  ].join('\n');
}

/** Refusal reasons the SEND GATE can hand back — `compose.ts`'s closed set, restated for the UI. */
const REFUSAL_TEXT: Record<string, string> = he.composer.scheduleRefusal;

export function ComposerScreen() {
  const me = useMe();
  const navigate = useNavigate();
  const toast = useToast();
  const [searchParams] = useSearchParams();

  const home = useQuery<HomeData>('/api/home');
  const settings = useQuery<SettingsView>('/api/settings');
  const filesList = useQuery<{ files: FileSummary[] }>('/api/files');

  const [subject, setSubject] = useState('');
  const [body, setBody] = useState('');
  const [tab, setTab] = useState<PreviewTab>('filtered');
  const [acknowledged, setAcknowledged] = useState(false);

  const [broadcastId, setBroadcastId] = useState<string | null>(null);
  const idRef = useRef<string | null>(null);
  const [saveState, setSaveState] = useState<'idle' | 'saving' | 'saved' | 'error'>('idle');
  const [serverLint, setServerLint] = useState<LintOutcome | null>(null);
  const [lintBusy, setLintBusy] = useState(false);
  const saveTimerRef = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const insertedFromQueryRef = useRef(false);

  const [filePickerOpen, setFilePickerOpen] = useState(false);
  const [confirmOpen, setConfirmOpen] = useState(false);
  const [scheduleBusy, setScheduleBusy] = useState(false);
  const [scheduleError, setScheduleError] = useState<string | null>(null);

  useEffect(() => { idRef.current = broadcastId; }, [broadcastId]);

  const commercialLabel = settings.data?.settings.commercialLabel ?? true;
  const identityLine = settings.data?.settings.senderIdentityLine ?? '';
  const fullSubject = commercialLabel
    ? `[${he.composer.advertisingPrefix}] ${subject}`.trim()
    : subject;

  // ---------------------------------------------------------------------------------------------
  // Draft autosave (PATCH) + the server lint that follows every successful save
  // ---------------------------------------------------------------------------------------------

  const persist = async (): Promise<DraftBroadcast | null> => {
    setSaveState('saving');
    try {
      const draft = idRef.current
        ? await api<DraftBroadcast>(`/api/broadcasts/${idRef.current}`, {
          method: 'PATCH', body: { subject, bodyText: body },
        })
        : await api<DraftBroadcast>('/api/broadcasts', {
          method: 'POST', body: { subject, bodyText: body },
        });
      idRef.current = draft.id;
      setBroadcastId(draft.id);
      setSaveState('saved');
      return draft;
    } catch {
      setSaveState('error');
      return null;
    }
  };

  const runServerLint = async (id: string) => {
    setLintBusy(true);
    try {
      const outcome = await api<LintOutcome>(`/api/broadcasts/${id}/lint`, { method: 'POST' });
      setServerLint(outcome);
    } catch { /* the bar keeps its last known result rather than going blank */ }
    finally { setLintBusy(false); }
  };

  const saveAndLint = async () => {
    const draft = await persist();
    if (draft) {
      // `updateDraft` itself clears the acknowledgement on every edit; mirror that here so the
      // checkbox never shows a stale "acknowledged" for findings the owner has not actually seen.
      setAcknowledged(false);
      void runServerLint(draft.id);
    }
  };

  useEffect(() => {
    if (subject.trim() === '' && body.trim() === '') return undefined;
    if (saveTimerRef.current) clearTimeout(saveTimerRef.current);
    saveTimerRef.current = setTimeout(() => { void saveAndLint(); }, 900);
    return () => { if (saveTimerRef.current) clearTimeout(saveTimerRef.current); };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [subject, body]);

  const runLintNow = () => {
    if (saveTimerRef.current) clearTimeout(saveTimerRef.current);
    void saveAndLint();
  };

  // ---------------------------------------------------------------------------------------------
  // Insert file (§2.4 item 4)
  // ---------------------------------------------------------------------------------------------

  const insertFileBlock = async (fileId: string) => {
    try {
      const detail = await api<{ file: FileDetail }>(`/api/files/${fileId}`);
      const address = detail.file.paths.requestAddress?.address;
      if (!address) { toast(he.errors.generic); return; }
      const block = buildComposerFileBlock({
        id: fileId, name: detail.file.name, sizeBytes: detail.file.sizeBytes, requestAddress: address,
      });
      setBody((prev) => (prev.trim() === '' ? block : `${prev}\n\n${block}`));
      setFilePickerOpen(false);
    } catch { toast(he.errors.generic); }
  };

  // Arriving from a file's own "הוספה לדיוור חדש" action (`?file=<id>`): insert it once, the
  // moment this screen mounts, exactly as if the owner had just picked it from the list here.
  useEffect(() => {
    const fileId = searchParams.get('file');
    if (!fileId || insertedFromQueryRef.current) return;
    insertedFromQueryRef.current = true;
    void insertFileBlock(fileId);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [searchParams]);

  // ---------------------------------------------------------------------------------------------
  // Lint rendering — server result once one exists; the instant local subset until then
  // ---------------------------------------------------------------------------------------------

  const localItems = useMemo(
    () => localLint({ subject: fullSubject, body, commercialLabel, senderIdentityLine: identityLine }),
    [fullSubject, body, commercialLabel, identityLine]);

  const lintItems: LintItem[] = serverLint ? serverLint.findings.map(findingToLintItem) : localItems;

  const footer = useMemo(() => {
    const core = (settings.data?.unsubscribeCore ?? '')
      .replace('{unsubscribeAddress}', `cust-${me.tenant.slug}+unsub-<אישי לכל נמען>@…`);
    return [
      '--',
      identityLine || '…',
      settings.data?.settings.unsubscribeIntro ?? '',
      core,
    ].filter(Boolean).join('\n');
  }, [settings.data, identityLine, me.tenant.slug]);

  if (home.loading && !home.data) return <Loading label={he.shell.loading} />;

  const active = home.data?.counters.active ?? 0;
  const pending = home.data?.counters.pending ?? 0;

  // §2.4/AC-B4: the SEND gate trusts only the server's authoritative result — never the instant
  // local subset, which cannot see most of the rule set at all.
  const canSend = broadcastId !== null && serverLint !== null && serverLint.sendable
    && (serverLint.warnings.length === 0 || acknowledged)
    && saveState !== 'saving' && !lintBusy;

  const disabledReason = broadcastId === null
    ? he.composer.emptyDisabledReason
    : saveState === 'saving' ? he.composer.draftSaving
      : lintBusy ? he.composer.lintChecking
        : serverLint === null ? he.composer.lintNotRunYet
          : serverLint.blocking.length > 0 ? he.composer.sendDisabledReason
            : serverLint.warnings.length > 0 && !acknowledged ? he.composer.lintAck
              : he.composer.lintNotRunYet;

  const doSchedule = async () => {
    if (!idRef.current) return;
    setScheduleBusy(true);
    setScheduleError(null);
    try {
      const outcome = await api<ScheduleOutcome>(
        `/api/broadcasts/${idRef.current}/schedule`, { method: 'POST', body: {} });
      if (outcome.ok) {
        toast(he.composer.scheduled);
        navigate(`/broadcasts/${idRef.current}`, { state: { sendAt: outcome.sendAt } });
        return;
      }
      // A refusal is a 200, not a throw (compose.ts): re-render the bar from the FRESH result the
      // gate just produced, rather than the possibly-stale one this screen already had, and close
      // the modal — its own `שליחה` has no gating of its own, so the owner must return to the
      // composer, where the disabled reason and the lint panel now reflect the real refusal,
      // before they can try again.
      setServerLint(outcome.lint);
      setConfirmOpen(false);
      toast(REFUSAL_TEXT[outcome.reason] ?? he.composer.scheduleFailed);
    } catch (err) {
      setScheduleError(err instanceof ApiError && err.isOffline ? he.errors.offline : he.composer.scheduleFailed);
    } finally {
      setScheduleBusy(false);
    }
  };

  return (
    <>
      <ScreenHeader title={he.composer.title} />

      <div className="composer">
        <div className="composer__pane">
          {/* AC-S4 / AC-B1 as UI: read-only, first thing on the screen, no control at all. */}
          <Section title={he.composer.recipients}>
            <p className="composer__recipients">
              {he.interpolate(he.composer.recipientsCount, { n: formatNumber(active) }).join('')}
            </p>
            <p className="composer__excluded">
              {he.interpolate(he.composer.recipientsExcluded, { n: formatNumber(pending) }).join('')}
            </p>
          </Section>

          <div className="composer__subject">
            {commercialLabel ? (
              // A locked, non-editable chip: the owner types AFTER it (§2.4).
              <span className="subject-prefix">[{he.composer.advertisingPrefix}]</span>
            ) : null}
            <TextField
              label={he.composer.subject}
              help={commercialLabel ? he.composer.advertisingHelp : undefined}
              value={subject}
              onChange={(e) => setSubject(e.currentTarget.value)}
            />
          </div>

          <TextArea
            label={he.composer.body}
            rows={14}
            value={body}
            onChange={(e) => setBody(e.currentTarget.value)}
          />

          {/* The absence of an image button is the cheapest filter-safety control we have (§2.4),
              so the toolbar is deliberately this one insert and nothing else. */}
          <div className="composer__inserts">
            <Button variant="secondary" size="sm" onClick={() => setFilePickerOpen(true)}>
              {he.composer.addFile}
            </Button>
          </div>

          <p className="footnote">
            {saveState === 'saving' ? he.composer.draftSaving
              : saveState === 'saved' ? he.composer.draftSaved
                : saveState === 'error' ? he.composer.draftSaveFailed : null}
          </p>

          <Section title={he.composer.footerPreview}>
            <pre className="paste-block paste-block--compact">{footer}</pre>
            <Link to="/settings" className="btn btn--text btn--sm">{he.composer.editSignature}</Link>
          </Section>
        </div>

        <div className="composer__pane">
          <Tabs<PreviewTab>
            ariaLabel={he.composer.previewFiltered}
            active={tab}
            onSelect={setTab}
            items={[
              { key: 'filtered', label: he.composer.previewFiltered },
              { key: 'emailOnly', label: he.composer.previewEmailOnly },
              { key: 'plain', label: he.composer.previewPlain },
            ]}
          />
          <p className="preview-caption">{he.composer.previewCaption}</p>
          {body.trim() === '' && subject.trim() === '' ? (
            <EmptyState title={he.composer.previewEmptyTitle} body={he.composer.previewEmptyBody} />
          ) : (
            <MailPreview
              mode={tab === 'plain' ? 'plain' : 'rendered'}
              subject={fullSubject}
              body={`${body}\n\n${footer}`}
            />
          )}
        </div>
      </div>

      {/* Always visible, including clean (§4.12), and the disabled send states its reason. */}
      <div className="composer__footer">
        <div className="composer__lint-actions">
          {broadcastId === null ? (
            <Button variant="secondary" size="sm" disabled disabledReason={he.composer.emptyDisabledReason}>
              {he.composer.runLint}
            </Button>
          ) : (
            <Button variant="secondary" size="sm" loading={lintBusy} onClick={runLintNow}>
              {he.composer.runLint}
            </Button>
          )}
        </div>
        <LintBar items={lintItems} acknowledged={acknowledged} onAcknowledge={setAcknowledged} />
        {canSend ? (
          <Button variant="primary" onClick={() => setConfirmOpen(true)}>{he.composer.send}</Button>
        ) : (
          <Button variant="primary" disabled disabledReason={disabledReason}>{he.composer.send}</Button>
        )}
      </div>

      {/* The file picker (§2.4 item 4) — insert an already-uploaded file's block. */}
      <Modal
        open={filePickerOpen}
        title={he.composer.insertFileTitle}
        onClose={() => setFilePickerOpen(false)}
        footer={<Button variant="secondary" onClick={() => setFilePickerOpen(false)}>{he.composer.insertFileClose}</Button>}
      >
        {filesList.loading && !filesList.data ? <Loading label={he.shell.loading} /> : null}
        {filesList.data && filesList.data.files.length === 0 ? (
          <EmptyState
            title={he.empty.files.title} body={he.empty.files.body}
            action={<Link to="/files" className="btn btn--secondary btn--sm">{he.files.title}</Link>}
          />
        ) : null}
        {filesList.data && filesList.data.files.length > 0 ? (
          <ul className="file-picker">
            {filesList.data.files.map((f) => (
              <li key={f.id} className="file-picker__item">
                <span className="file-picker__name"><UserText value={f.name} /></span>
                <span className="file-picker__size num">{formatBytes(f.sizeBytes)}</span>
                <Button variant="secondary" size="sm" onClick={() => void insertFileBlock(f.id)}>
                  {he.composer.insertFilePick}
                </Button>
              </li>
            ))}
          </ul>
        ) : null}
      </Modal>

      {/* The send confirmation (§2.4) — the last irreversible step gets a full stop. */}
      <Modal
        open={confirmOpen}
        title={he.interpolate(he.composer.confirmTitle, { subject: fullSubject }).join('')}
        onClose={() => { setConfirmOpen(false); setScheduleError(null); }}
        footer={(
          <>
            <Button variant="secondary" onClick={() => { setConfirmOpen(false); setScheduleError(null); }}>
              {he.composer.cancel}
            </Button>
            <Button variant="primary" loading={scheduleBusy} data-autofocus onClick={() => void doSchedule()}>
              {he.composer.send}
            </Button>
          </>
        )}
      >
        <PairGrid>
          <Pair label={he.composer.confirmFields.recipients}>
            {he.interpolate(he.composer.recipientsCount, { n: formatNumber(active) }).join('')}
          </Pair>
          <Pair label={he.composer.confirmFields.excluded}>
            {he.interpolate(he.composer.recipientsExcluded, { n: formatNumber(pending) }).join('')}
          </Pair>
          <Pair label={he.composer.confirmFields.sentAs}><UserText value={me.tenant.displayName} /></Pair>
          <Pair label={he.composer.confirmFields.repliesTo}><Machine value={me.tenant.ownerEmail} /></Pair>
          <Pair label={he.composer.confirmFields.removal}>{he.composer.confirmRemoval}</Pair>
          <Pair label={he.composer.confirmFields.lint}>
            {serverLint?.status === 'warn' ? he.composer.confirmLintWarned : he.composer.confirmLintPassed}
          </Pair>
        </PairGrid>
        {scheduleError ? (
          <InfoStrip tone="warn">{scheduleError}</InfoStrip>
        ) : null}
      </Modal>
    </>
  );
}
