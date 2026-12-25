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
 * TWO WAYS TO WRITE. A new message is DESIGNED (blocks, `components/designer`); "plain text" is one click
 * away, and a text draft opens as text. The server derives a designed message's words, so a designed draft
 * is saved as `design` alone, never with `bodyText`. A block that is still missing something is saved beside it as
 * `unfinished`, with its place: it holds the send, and nothing typed is lost.
 *
 * NOTHING IS LOST SILENTLY. An edit the server does not have yet is also in this browser (`lib/unsaved.ts`), per person
 * and draft. A failed save tries again by itself; an ended session is signed into over the page; every save names the
 * version it was made on, so a draft that moved on elsewhere refuses it and the owner chooses.
 *
 * THE DRAFT LIFECYCLE. A draft is reopened with `?draft=<id>` (the drafts tab, `?step=` lands on a step); a new message has
 * no id in its address, so the composer owns its own `broadcastId` in local state: the first edit that
 * leaves both fields non-empty debounces into a `POST /api/broadcasts` (create), and every edit
 * after that debounces into a `PATCH /api/broadcasts/:id`. Each successful save re-runs the
 * server lint, because `updateDraft` itself invalidates the previous result on every edit — the
 * bar showing a stale "pass" after a change would be worse than a brief "בודקים…" (compose.ts's
 * own comment: "the whole point of AC-B4 is that the thing that goes out is the thing that was
 * checked").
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
import { useFlushBeforeReload } from '../lib/language.ts';
import * as message from '../i18n/message.he.ts';
import { useCallback, useEffect, useMemo, useRef, useState, type MouseEvent } from 'react';
import { Link, useNavigate, useSearchParams } from 'react-router-dom';
import { UserText } from '../lib/bidi.tsx';
import {
  Button, EmptyState, Loading, Modal, TextArea, TextField,
} from '../components/primitives.tsx';
import { Tabs } from '../components/data.tsx';
import { InfoStrip, ScreenHeader, Section } from '../components/status.tsx';
import { AudiencePicker, choosableGroups } from '../components/audience.tsx';
import { ComposerGuide } from '../components/campaigns/ComposerGuide.tsx';
import { stepAnchor, type StepsView } from '../components/campaigns/Steps.tsx';
import { SendModal } from '../components/sendModal.tsx';
import { SaveAsTemplateDialog } from '../components/saveAsTemplate.tsx';
import { HandoverStrip, ReadyButton } from '../components/campaigns/Handover.tsx';
import { TestSendButton } from '../components/testSend.tsx';
import { MailPreview } from '../components/evidence.tsx';
import { DesignEditor, type Jump } from '../components/designer/DesignEditor.tsx';
import { designRefusal, type DesignRefusal } from '../components/designer/designErrors.ts';
import { fileFacts } from '../components/designer/fileFacts.ts';
import { FilePickerDialog } from '../components/designer/FilePickerDialog.tsx';
import { GalleryDialog } from '../components/designer/GalleryDialog.tsx';
import { ModeChoice, type Mode } from '../components/designer/ModeChoice.tsx';
import { useBrand } from '../components/designer/useBrand.ts';
import { PreviewPane, Toggle } from '../components/designer/PreviewPane.tsx';
import { people as hp } from '../i18n/index.ts';
import type { FieldList } from '../lib/people.ts';
import { NameDialog } from '../components/designer/RichTextField.tsx';
import { useDesignHistory } from '../components/designer/useDesignHistory.ts';
import { campaigns as hc } from '../i18n/index.ts';
import { designer as heD } from '../i18n/index.ts';
import { writing as hw } from '../i18n/index.ts';
import { LeaveGuard } from '../components/LeaveGuard.tsx';
import { SignInAgain, useOwnSignIn } from '../components/SignInAgain.tsx';
import { dropUnsaved, keepUnsaved, listUnsaved, newClientKey, newPageId, SIGNED_OUT, unsavedKey, type UnsavedEntry } from '../lib/unsaved.ts';
import {
  addBlock, designText, emptyDesign, fieldKey, fieldsWithoutFallback, hasOwnWords, incompleteBlocks, insertAt, isNameToken, isContentBlock, joinDesign, newBlock, onlyConditional, splitDesign,
} from '../lib/design.ts';
import { LintBar, SENDER_DETAILS, findingToLintItem, type LintItem } from '../components/narration.tsx';
import { firstHour } from '../i18n/index.ts';
import { main as he } from '../i18n/index.ts';
import { LEAVING_SECONDS, formatBytes, formatDateTime, formatNumber, secondsUntil } from '../lib/format.ts';
import {
  api, ApiError,
  type AudienceChoice, type BroadcastReview, type DraftBroadcast, type EmailDesign, type FileDetail, type GalleryItem,
  type GroupView, type Handover, type HomeData, type LintOutcome, type ScheduleOutcome, type SettingsView, type TemplateView,
} from '../lib/api.ts';
import {
  assistantEnabled, audienceComplete, codeOf, pauseView, stripSubjectLabel, type PauseView,
} from '../lib/ft2.ts';
import { useAuth, useIsOwner, useMe, useQuery, useToast, whoIsSignedIn } from '../lib/hooks.tsx';
import { ScreenLink } from '../components/refused.tsx';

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
  subjectB?: string | null;
  /** Keys of the owner's own fields, so that `{עיר}` with no fallback is pointed at as `{שם}` is. */
  fieldKeys?: ReadonlySet<string>;
  /** A designed message: facts about its group-conditional blocks (L-14). */
  conditional?: { onlyConditional: boolean; missingGroup: boolean };
}): LintItem[] {
  const items: LintItem[] = [];

  // L-08 — subject empty or over 70 characters.
  if (input.subject.trim() === '' || input.subject.length > 70) {
    items.push({
      id: 'L-08', severity: 'warn',
      ...he.composer.localLint.subject,
    });
  }

  // L-09 — commercial labelling on, but the prefix was removed by a paste.
  if (input.commercialLabel && !input.subject.startsWith(`[${he.composer.advertisingPrefix}]`)) {
    items.push({
      id: 'L-09', severity: 'block',
      ...he.composer.localLint.label,
    });
  }

  // L-10 — the mandatory identity line is missing (only reachable via a Settings misconfig).
  if (input.senderIdentityLine.trim() === '') {
    items.push({
      id: 'L-10', severity: 'block',
      ...he.composer.localLint.identity, to: SENDER_DETAILS,
    });
  }

  // L-04 — a link whose visible text is not the URL itself.
  const markdownLink = /\[[^\]]+\]\((https?:\/\/[^)]+)\)/.exec(input.body);
  if (markdownLink) {
    items.push({
      id: 'L-04', severity: 'block',
      ...he.composer.localLint.hiddenLink,
    });
  }

  // L-03 — a bare external link. A warning, not a block: it may be the right call for the
  // filtered-internet audience, and §2.4 grades it accordingly.
  const bareLink = /https?:\/\/\S+/.exec(input.body);
  if (bareLink && !markdownLink) {
    items.push({
      id: 'L-03', severity: 'warn',
      ...he.composer.localLint.externalLink,
    });
  }

  // L-13 — a name with no fallback word leaves a gap for every reader whose name is unknown.
  const bare = [input.subject, input.subjectB ?? '', input.body].flatMap((x) => fieldsWithoutFallback(x, input.fieldKeys))[0];
  if (bare !== undefined) {
    items.push({
      id: 'L-13', severity: 'warn',
      ...(isNameToken(bare) ? {
        ...he.composer.localLint.emptyName(bare),
      } : hp.lint.noFallback(bare)),
    });
  }

  // L-14 — a condition nobody can satisfy, or a message some readers would get empty.
  if (input.conditional?.missingGroup) {
    items.push({
      id: 'L-14', severity: 'block',
      ...he.composer.localLint.groupGone,
    });
  } else if (input.conditional?.onlyConditional) {
    items.push({
      id: 'L-14', severity: 'block',
      ...he.composer.localLint.onlyConditional,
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
    `  ${file.requestAddress}`,
    rule,
  ].join('\n');
}

/** A filter on the way can put its own page, with a 200, in the place of our answer: that is no answer. */
function answered<T extends { id: string }>(d: T): T {
  if (typeof (d as T | null | undefined)?.id !== 'string') throw new ApiError(0, 'offline', 'not an answer of the server');
  return d;
}

/** Refusal reasons the SEND GATE can hand back — `compose.ts`'s closed set, restated for the UI. */
const REFUSAL_TEXT: Record<string, string> = he.composer.scheduleRefusal;

/** Another person, or another business, is another page: nothing of this one may be saved there. */
export function ComposerScreen() {
  const me = useMe(), who = `${me.user.id}/${me.tenant.id}`;
  return <Composer key={who} who={who} />;
}

function Composer({ who }: { who: string }) {
  const me = useMe();
  const owner = useIsOwner();
  const { returnHere } = useAuth();
  const navigate = useNavigate();
  const toast = useToast();
  const [searchParams, setSearchParams] = useSearchParams();

  const home = useQuery<HomeData>('/api/home');
  const settings = useQuery<SettingsView>('/api/settings');
  const groupsQuery = useQuery<{ groups: GroupView[] }>('/api/groups');
  const ownFields = useQuery<FieldList>('/api/subscriber-fields').data?.fields;
  const fieldKeys = useMemo(() => new Set((ownFields ?? []).map((f) => fieldKey(f.name))), [ownFields]);
  const groups = groupsQuery.data?.groups ?? [];
  const hasGroups = choosableGroups(groups).length > 0;

  const [subject, setSubject] = useState('');
  const [body, setBody] = useState('');
  const draftParam = searchParams.get('draft');
  // A new message starts designed. An existing draft says what it is when it is read.
  const [mode, setMode] = useState<Mode>(draftParam ? 'text' : 'designed');
  const history = useDesignHistory();
  const { look } = useBrand();
  const design = history.design;
  /** `null`: one subject. A string (even empty): the owner is testing two. */
  const [subjectB, setSubjectB] = useState<string | null>(null);
  const [automationId, setAutomationId] = useState<string | null>(searchParams.get('automation'));
  const [stepActive, setStepActive] = useState(false);
  const isStep = automationId !== null;
  const isStepRef = useRef(isStep);
  isStepRef.current = isStep;
  /** What a queued save reads: always what is on screen when it runs. */
  const latest = useRef({ subject, body, mode, subjectB });
  latest.current = { subject, body, mode, subjectB };
  /** Whether the stored draft is designed: a text save over one has to say `design: null`. */
  const serverDesignedRef = useRef(false);
  /** `undefined` = not known, so it is said again. */
  const serverSubjectBRef = useRef<string | null | undefined>(null);
  const [serverText, setServerText] = useState('');
  const [previewVersion, setPreviewVersion] = useState(0);
  const [hasPreview, setHasPreview] = useState(false);
  const [refused, setRefused] = useState<DesignRefusal | null>(null);
  const [pane, setPane] = useState<'edit' | 'preview'>('edit');
  const [jump, setJump] = useState<Jump | null>(null);
  const [galleryOpen, setGalleryOpen] = useState(false);
  const [namingFor, setNamingFor] = useState<'subject' | 'subjectB' | 'body' | null>(null);
  const nameSpot = useRef({ start: 0, end: 0 });
  /** Set while the owner is asked whether to give up the design for plain words. */
  const [toText, setToText] = useState<{ replaceWith: string | null } | null>(null);
  const [converting, setConverting] = useState(false);
  const [tab, setTab] = useState<PreviewTab>('filtered');
  const [acknowledged, setAcknowledged] = useState(false);

  const [broadcastId, setBroadcastId] = useState<string | null>(null);
  const [aiAssisted, setAiAssisted] = useState(false);
  /** Between an editor and an owner; true of the version it was read for, because any change ends it. */
  const [handed, setHanded] = useState<Handover & { version: number | null }>({ ready: null, returned: null, version: null });
  const openedReview = useRef(false);
  const straightRef = useRef(false);
  useEffect(() => { if (straightRef.current && !openedReview.current) { openedReview.current = true; setSendOpen(true); } });
  const idRef = useRef<string | null>(null);
  const [pause, setPause] = useState<PauseView | null>(null);
  const reopenedPaused = pause !== null;
  // An allow-list (S-1 / CR-3), read through `pauseView`: the server says whether this pause can go
  // on (an `owner_inactive` pause can once the owner is active again); unknown or legacy cannot.
  const resumable = pause === null || pause.resumable;
  // The same people stay the audience when a pause continues its own materialised list.
  const audienceFixed = pause?.continuesSameList === true;
  const [sentCount, setSentCount] = useState<number | null>(null);
  const [serverGroupGone, setServerGroupGone] = useState(false);
  const [lockedAt, setLockedAt] = useState<string | null>(null);
  // While the draft is locked the composer is read-only: no text edit, no audience change, no new
  // file block. The only way out is "ביטול נעילה" (doc 24, gate 77 m-3 / P2-m3).
  const locked = lockedAt !== null;
  const lockedRef = useRef(false);
  lockedRef.current = locked || stepActive;
  const [unlocking, setUnlocking] = useState(false);
  const [saveState, setSaveState] = useState<'idle' | 'saving' | 'saved' | 'error'>('idle');
  const [serverLint, setServerLint] = useState<LintOutcome | null>(null);
  const [lintBusy, setLintBusy] = useState(false);
  const saveTimerRef = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const insertedFromQueryRef = useRef(false);

  const [filePickerOpen, setFilePickerOpen] = useState(false);
  const [sendOpen, setSendOpen] = useState(false);
  const [saveAsOpen, setSaveAsOpen] = useState(false);
  // FT-2: the audience. `kind: null` is "not chosen", never "everyone" (M6).
  const [audience, setAudience] = useState<AudienceChoice>({ kind: null, groupId: null });
  const audienceRef = useRef<AudienceChoice>(audience);
  // An edit is waiting for its debounce: the draft on the server is not yet what is on screen.
  const [editPending, setEditPending] = useState(false);
  const [openFailed, setOpenFailed] = useState(false);
  const [storedName, setStoredName] = useState<string | null>(null);
  /** The draft was deleted elsewhere. Nothing brings it back by itself; the owner may keep the words as a new one. */
  const [gone, setGone] = useState(false);
  const openedRef = useRef(false);

  // ---- what the server does not have yet ----
  /** Why the last save did not arrive. `offline` tries again by itself; the others wait for the owner. */
  const [trouble, setTrouble] = useState<'offline' | 'expired' | 'other' | 'business' | 'conflict' | null>(null);
  const conflictRef = useRef(false);
  conflictRef.current = trouble === 'conflict';
  const [tries, setTries] = useState(0);
  const [signingIn, setSigningIn] = useState(false);
  /** The version on the server that the words on screen were written over. */
  const versionRef = useRef<number | null>(null);
  /** A save whose answer never came: it may have arrived, so it is sent again as it was before anything newer. */
  type Sent = { id: string; key: string; body: object; refusals?: number };
  const unansweredRef = useRef<Sent | null>(null);
  /** The one on its way now. */
  const goingRef = useRef<Sent | null>(null);
  /** The name of this message until the server has given it an id (`clientKey`). */
  const clientKeyRef = useRef(newClientKey());
  /** The draft in the address is on its way: nothing can be written before it is here, or it would be written over. */
  const [opening, setOpening] = useState(draftParam !== null);
  const pageId = useRef(newPageId()).current;
  const [kept, setKept] = useState(true);
  const [found, setFound] = useState<UnsavedEntry[]>([]);

  useEffect(() => { idRef.current = broadcastId; }, [broadcastId]);
  useEffect(() => { audienceRef.current = audience; }, [audience]);

  const commercialLabel = settings.data?.settings.commercialLabel ?? true;
  const identityLine = settings.data?.settings.senderIdentityLine ?? '';
  const fullSubject = commercialLabel
    ? `[${he.composer.advertisingPrefix}] ${subject}`.trim()
    : subject;

  // ---------------------------------------------------------------------------------------------
  // Draft autosave (PATCH) + the server lint that follows every successful save
  // ---------------------------------------------------------------------------------------------

  // Single-flight (CR-4): every save is queued behind the one before it, and reads the draft id
  // WHEN IT RUNS, so two quick edits can never both POST and create two drafts. A save whose
  // content is already what the server holds is skipped: no PATCH, and the lint result stays. `lastSavedRef` is what the
  // server is KNOWN to hold: from the moment a save goes out until it is answered it is null, so returning to the last
  // saved words after a lost answer, a refusal or a conflict is a save like any other.
  const chainRef = useRef<Promise<unknown>>(Promise.resolve());
  const lastSavedRef = useRef<string | null>(null);
  const keyOf = (
    v: { subject: string; body: string; mode: Mode; subjectB: string | null }, d: EmailDesign | null,
    choice: AudienceChoice, paused: boolean,
  ) => JSON.stringify(paused ? [choice.kind, choice.groupId]
    : [v.subject, v.mode === 'designed' ? (d ? splitDesign(d) : null) : v.body, v.subjectB?.trim() || null, choice.kind, choice.groupId]);

  const currentKey = () => keyOf(latest.current, history.designRef.current, isStepRef.current ? { kind: null, groupId: null } : audienceRef.current, reopenedPaused);
  const worthKeeping = () => {
    const v = latest.current, d = history.designRef.current;
    return v.subject.trim() !== '' || (v.mode === 'text' ? v.body.trim() !== '' : d !== null && d.blocks.some((b) => isContentBlock(b) || hasOwnWords(b)));
  };
  /** The words on screen, into this browser, unless the server already has them. False: they are not kept. */
  const stash = (): boolean => {
    const stranded = lastSavedRef.current === null;   // locked with a save refused: these are not what is locked
    if ((lockedRef.current && !stranded) || reopenedPaused || currentKey() === lastSavedRef.current || (idRef.current === null && !worthKeeping())) return true;
    const v = latest.current, sent = unansweredRef.current ?? goingRef.current;
    const ok = keepUnsaved(unsavedKey(who, idRef.current, pageId), {
      v: 1, at: Date.now(), baseVersion: idRef.current === null ? null : versionRef.current,
      subject: v.subject, body: v.body, mode: v.mode, subjectB: v.subjectB, design: history.designRef.current, audience: audienceRef.current,
      ...(idRef.current === null ? { clientKey: clientKeyRef.current } : { pending: sent && sent.id === idRef.current ? { key: sent.key, body: sent.body } : null }),
    });
    if (ok && idRef.current !== null) dropUnsaved(unsavedKey(who, null, pageId));
    setKept(ok);
    return ok;
  };
  const stashRef = useRef(stash);
  stashRef.current = stash;
  const forget = () => { dropUnsaved(unsavedKey(who, idRef.current, pageId)); dropUnsaved(unsavedKey(who, null, pageId)); };

  const patchDraft = (id: string, content: object) => api<DraftBroadcast>(`/api/broadcasts/${id}`, {
    method: 'PATCH', body: { ...content, ...(versionRef.current === null ? {} : { baseVersion: versionRef.current }) },
  });

  const persistNow = async (audienceOverride?: AudienceChoice): Promise<DraftBroadcast | 'unchanged' | null> => {
    // The audience travels only when it is complete: a half-made choice is not sent, so the
    // server keeps the last complete one (and refuses to send until a choice exists).
    // An automation message has no audience of its own.
    const choice = isStepRef.current ? { kind: null, groupId: null } : audienceOverride ?? audienceRef.current;
    const audiencePart = audienceComplete(choice)
      ? { audienceKind: choice.kind, audienceGroupId: choice.kind === 'group' ? choice.groupId : null }
      : {};
    const now = latest.current;
    // A new message with a subject and no part yet has its look to keep.
    const parts = now.mode === 'designed' ? splitDesign(history.designRef.current ?? emptyDesign(look)) : null;
    const payload = parts?.design ?? null;
    const key = keyOf(now, history.designRef.current, choice, reopenedPaused);
    // A locked draft refuses every PATCH (409 broadcast_locked), a no-op autosave included: never send one.
    if (lockedRef.current) {
      if (idRef.current && lastSavedRef.current === null) { stash(); setSaveState('error'); return null; }
      setSaveState('saved'); return 'unchanged';
    }
    // The stored draft moved on: nothing is written over it, and nothing here is thrown away, until the owner chooses.
    if (conflictRef.current) { stash(); setSaveState('error'); return null; }
    if (idRef.current && key === lastSavedRef.current) { forget(); setSaveState('saved'); return 'unchanged'; }
    // A paused broadcast accepts only its audience (the text was reviewed and stays as it was).
    if (reopenedPaused && idRef.current && Object.keys(audiencePart).length === 0) { setSaveState('saved'); return null; }
    // Signed out, or somebody else signed in, while this save waited its turn: it is not theirs to receive.
    const session = whoIsSignedIn();
    if (session !== who) { stash(); setSaveState('error'); setTrouble(session === null ? 'expired' : session.split('/')[0] === me.user.id ? 'business' : 'other'); return null; }
    const second = isStepRef.current ? null : now.subjectB?.trim() || null;
    const content = () => ({
      subject: now.subject,
      ...(now.mode === 'text'
        ? { bodyText: now.body, ...(serverDesignedRef.current ? { design: null, unfinished: null } : {}) }
        : payload === null ? { design: null, bodyText: '', unfinished: parts!.unfinished } : { design: payload, unfinished: parts!.unfinished }),
      ...(second !== serverSubjectBRef.current ? { subjectB: second } : {}),
    });
    setSaveState('saving');
    const first = content();
    lastSavedRef.current = null;
    if (!reopenedPaused) { serverDesignedRef.current = true; serverSubjectBRef.current = undefined; }
    const send = async (sent: Sent): Promise<DraftBroadcast> => {
      goingRef.current = sent;
      const d = answered(await patchDraft(sent.id, sent.body));
      goingRef.current = null; unansweredRef.current = null;
      versionRef.current = d.contentVersion ?? null;
      return d;
    };
    try {
      const lost = unansweredRef.current;
      if (lost && lost.id === idRef.current && lost.key !== key) {
        try { await send(lost); } catch (err) {
          // Refused for what it says: then it never arrived, and what is on screen now is judged for itself.
          if (!(err instanceof ApiError) || err.status !== 400) throw err;
          unansweredRef.current = null;
        }
      }
      let draft: DraftBroadcast | null = null, repeated = false;
      if (idRef.current === null) {
        const made = answered(await api<DraftBroadcast & { repeated?: true }>('/api/broadcasts', {
          method: 'POST', body: { ...first, ...audiencePart, clientKey: clientKeyRef.current },
        }));
        idRef.current = made.id;
        versionRef.current = made.contentVersion ?? null;
        setBroadcastId(made.id);
        // An earlier create did arrive. It holds what was written then; somebody may have opened and changed it since.
        repeated = made.repeated === true;
        if (repeated && made.contentVersion !== 1) throw new ApiError(409, 'draft_changed', 'the draft was changed since it was made');
        if (!repeated) draft = made;
      }
      draft ??= await send({ id: idRef.current, key, body: reopenedPaused ? audiencePart : { ...(repeated ? content() : first), ...audiencePart } });
      lastSavedRef.current = key;
      if (currentKey() === key) forget(); else stash();
      setTrouble(null); setTries(0);
      if (!reopenedPaused) {
        if (now.mode === 'text') serverDesignedRef.current = false;
        else serverDesignedRef.current = true;
        serverSubjectBRef.current = second;
      }
      setBroadcastId(draft.id);
      setServerText(draft.bodyText ?? '');
      setHasPreview(payload !== null);
      setPreviewVersion((v) => v + 1);
      setRefused(null);
      if (draft.aiAssisted !== undefined) setAiAssisted(draft.aiAssisted === true);
      setSaveState('saved');
      return draft;
    } catch (err) {
      const code = codeOf(err);
      const noAnswer = err instanceof ApiError && (err.isOffline || err.status >= 500 || err.code === 'error');
      const refusedAt = err instanceof ApiError && (err.isUnauthorized || code === 'business_changed' || code === 'signed_in_as_other');
      if (noAnswer) {
        const going = goingRef.current as Sent | null;
        // A plain 500 is our own server saying it did nothing. One that keeps being refused so must not block what came after it.
        if (going && err.status !== 500) unansweredRef.current ??= going;
        else if (going && going === unansweredRef.current && (going.refusals = (going.refusals ?? 0) + 1) >= 3) unansweredRef.current = null;
      } else if (!refusedAt) unansweredRef.current = null;
      goingRef.current = null;
      stash();
      setSaveState('error');
      // Locked in the meantime (the send modal, or another tab): the lock strip says so, and these words wait for the unlock.
      if (code === 'broadcast_locked') { lockedRef.current = true; setLockedAt((prev) => prev ?? new Date().toISOString()); setTrouble(null); return null; }
      if (noAnswer) { setTrouble('offline'); setTries((n) => n + 1); return null; }
      if (code === 'business_changed') { setTrouble('business'); return null; }   // the app says it over the page; the way back is on the strip
      if (refusedAt) { setTrouble(code === 'signed_in_as_other' ? 'other' : 'expired'); setSigningIn(true); return null; }
      if (code === 'draft_changed') { conflictRef.current = true; setTrouble('conflict'); return null; }
      setTrouble(null);
      if (code === 'not_found' && idRef.current && !isStepRef.current) { setGone(true); return null; }
      setRefused(designRefusal(err, payload));
      if (code === 'owner_only') toast(he.sendModal.ownerOnly);
      return null;
    }
  };

  const persist = (audienceOverride?: AudienceChoice): Promise<DraftBroadcast | 'unchanged' | null> => {
    const run = chainRef.current.then(() => persistNow(audienceOverride));
    chainRef.current = run.catch(() => undefined);
    return run;
  };

  const runServerLint = async (id: string) => {
    setLintBusy(true);
    try {
      const outcome = await api<LintOutcome>(`/api/broadcasts/${id}/lint`, { method: 'POST' });
      setServerLint(outcome);
    } catch { /* the bar keeps its last known result rather than going blank */ }
    finally { setLintBusy(false); }
  };

  const saveAndLint = async (audienceOverride?: AudienceChoice, force = false) => {
    setEditPending(false);
    const draft = await persist(audienceOverride);
    if (draft === 'unchanged') {
      if (force && idRef.current) void runServerLint(idRef.current);
      return;
    }
    if (draft) {
      // `updateDraft` itself clears the acknowledgement on every edit; mirror that here so the
      // checkbox never shows a stale "acknowledged" for findings the owner has not actually seen.
      setAcknowledged(false);
      void runServerLint(draft.id);
    }
  };

  useEffect(() => {
    const nothing = broadcastId === null && !worthKeeping();
    if (nothing) { setEditPending(false); return undefined; }
    if (!openedRef.current && searchParams.get('draft')) return undefined;
    setEditPending(true);
    if (saveTimerRef.current) clearTimeout(saveTimerRef.current);
    saveTimerRef.current = setTimeout(() => { void saveAndLint(); }, 900);
    const keep = setTimeout(() => stashRef.current(), 250);
    return () => { clearTimeout(keep); if (saveTimerRef.current) clearTimeout(saveTimerRef.current); };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [subject, body, subjectB, mode, design, audience.kind, audience.groupId]);

  // No connection, or a server that did not answer: again as soon as the browser says it is back, and every little while.
  const saveNow = useRef(() => undefined as unknown);
  saveNow.current = () => { if (saveTimerRef.current) clearTimeout(saveTimerRef.current); return saveAndLint(); };
  useEffect(() => {
    if (trouble !== 'offline') return undefined;
    const again = () => { void saveNow.current(); };
    const timer = setTimeout(again, [5, 10, 20, 30][Math.min(tries, 4) - 1]! * 1000);
    window.addEventListener('online', again);
    return () => { clearTimeout(timer); window.removeEventListener('online', again); };
  }, [trouble, tries]);
  useEffect(() => {
    const keep = () => stashRef.current();
    // Signed out in another tab: the copy is gone, and `stash` finds out and says so.
    const out = (e: StorageEvent) => { if (e.key === SIGNED_OUT) keep(); };
    window.addEventListener('pagehide', keep); window.addEventListener('storage', out);
    return () => { window.removeEventListener('pagehide', keep); window.removeEventListener('storage', out); };
  }, []);

  // Leaving by any other link inside the app: the edit that was still waiting for its pause is sent on the way out.
  const pendingRef = useRef(false);
  pendingRef.current = editPending && !lockedRef.current;
  const persistRef = useRef(persist);
  persistRef.current = persist;
  const atRiskRef = useRef(false);
  useFlushBeforeReload(async () => { if (pendingRef.current || atRiskRef.current) { stashRef.current(); await persistRef.current(); } });
  useEffect(() => () => { if (pendingRef.current) { stashRef.current(); void persistRef.current(); } }, []);

  const runLintNow = () => {
    if (saveTimerRef.current) clearTimeout(saveTimerRef.current);
    void saveAndLint(undefined, true);
  };

  // ---------------------------------------------------------------------------------------------
  // Arriving with `?draft=<id>` (a template just used) or `?group=<id>` (written from a group page)
  // ---------------------------------------------------------------------------------------------

  /** `instead`: opened over words that are on screen now. They go only when the draft is here, and only if they are still the same. */
  const openDraft = async (id: string, instead?: string): Promise<void> => {
    try {
      const review = answered(await api<BroadcastReview>(`/api/broadcasts/${id}/review`));
      const stepId = review.automationId ?? searchParams.get('automation');
      // A step of an automation that is running is shown, read-only, rather than refused.
      const running = Boolean(stepId) && review.status === 'sending';
      if (review.status !== 'draft' && review.status !== 'paused' && !running) {
        if (instead === undefined) { setOpenFailed(true); setOpening(false); } else toast(he.composerFt2.openDraftFailed);
        return;
      }
      if (instead !== undefined) {
        if (currentKey() !== instead) { toast(hw.conflict.movedOn); return; }
        forget();
        conflictRef.current = false; setTrouble(null); setSaveState('idle'); setEditPending(false);
        if (saveTimerRef.current) clearTimeout(saveTimerRef.current);
      }
      setOpening(false);
      setAutomationId(stepId ?? null);
      setStepActive(running);
      isStepRef.current = Boolean(stepId);
      lockedRef.current = running || review.sendLockedAt !== null;
      // The review carries everything the pause needs: reason, `resumable`, `alreadyReceived`, `remaining`.
      setPause(review.status === 'paused' ? pauseView(review) : null);
      setLockedAt(review.sendLockedAt);
      setAiAssisted(review.aiAssisted === true);
      setHanded({ ready: review.ready ?? null, returned: review.returned ?? null, version: review.contentVersion ?? null });
      setStoredName(review.internalName ?? '');
      idRef.current = review.id;
      setBroadcastId(review.id);
      const openSubject = commercialLabel ? stripSubjectLabel(review.subject) : review.subject;
      const openAudience = stepId ? { kind: null, groupId: null } : { kind: review.audience.kind, groupId: review.audience.groupId };
      const openSecond = review.subjectB ? (commercialLabel ? stripSubjectLabel(review.subjectB) : review.subjectB) : null;
      const openDesign = joinDesign(review.design ?? null, review.unfinished ?? null);
      const openMode: Mode = openDesign ? 'designed' : 'text';
      const loaded = { subject: openSubject, body: openDesign ? '' : review.bodyText, mode: openMode, subjectB: openSecond };
      latest.current = loaded;
      lastSavedRef.current = keyOf(loaded, openDesign, openAudience, review.status === 'paused');
      serverDesignedRef.current = openDesign !== null;
      versionRef.current = review.contentVersion ?? null;
      unansweredRef.current = null;
      audienceRef.current = openAudience;
      serverSubjectBRef.current = openSecond?.trim() || null;
      history.reset(openDesign);
      setMode(openMode);
      setSubjectB(openSecond);
      setServerText(review.bodyText);
      setHasPreview(Boolean(review.design));
      setSubject(openSubject);
      setBody(loaded.body);
      setAudience(openAudience);
      setServerGroupGone(review.audience.groupGone === true);
      setSentCount(review.status === 'paused' ? review.alreadyReceived : null);
      // Words of this draft that never reached the server, unless they are what it already has.
      setFound(review.status !== 'draft' || review.sendLockedAt !== null ? [] : listUnsaved(who, id, Date.now()).filter(({ key, value }) => {
        if (key === unsavedKey(who, id, pageId)) return false;
        if (keyOf(value, value.design, stepId ? { kind: null, groupId: null } : value.audience, false) !== lastSavedRef.current) return true;
        dropUnsaved(key); return false;
      }));
      void runServerLint(review.id);
    } catch (err) {
      const expired = err instanceof ApiError && err.isUnauthorized;
      if (instead !== undefined) { if (expired) setSigningIn(true); else toast(he.errors.generic); return; }
      if (codeOf(err) === 'business_changed') { openedRef.current = false; setTrouble('business'); }
      else if (expired) { openedRef.current = false; setTrouble('expired'); setSigningIn(true); } else { setOpenFailed(true); setOpening(false); }
    }
  };
  useEffect(() => {
    if (!draftParam || openedRef.current || settings.loading || trouble !== null) return;
    openedRef.current = true;
    void openDraft(draftParam);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [draftParam, settings.loading, trouble]);

  // A message that never reached the server is offered where a new one is started.
  useEffect(() => { if (!draftParam) setFound(listUnsaved(who, null, Date.now())); /* once: what was left before this page */ // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  const restoreFound = async ({ key, value }: UnsavedEntry) => {
    const id = idRef.current;
    if (id === null) {
      if (worthKeeping()) return;
      if (value.clientKey) clientKeyRef.current = value.clientKey;
    } else {
      // What was written here since the page opened goes to the server first: putting back the old may then be a conflict, never a loss.
      if (currentKey() !== lastSavedRef.current) await persist();
      if (currentKey() !== lastSavedRef.current) return;
      if (value.baseVersion !== null) versionRef.current = value.baseVersion;
      unansweredRef.current = value.pending ? { id, ...value.pending } : null;
      lastSavedRef.current = null;
    }
    latest.current = { subject: value.subject, body: value.body, mode: value.mode, subjectB: value.subjectB };
    audienceRef.current = value.audience;
    history.set(value.design);
    setSubject(value.subject); setBody(value.body); setMode(value.mode); setSubjectB(value.subjectB); setAudience(value.audience);
    if (stash()) dropUnsaved(key);
    setFound((all) => all.filter((x) => x.key !== key));
    toast(hw.restore.done);
  };
  const dropFound = (key: string) => { dropUnsaved(key); setFound((all) => all.filter((x) => x.key !== key)); };

  const groupParam = searchParams.get('group');
  const groupAppliedRef = useRef(false);
  useEffect(() => {
    if (!groupParam || groupAppliedRef.current || !groupsQuery.data) return;
    groupAppliedRef.current = true;
    if (groups.some((g) => g.id === groupParam && g.ownerSaved && g.archivedAt === null)) {
      setAudience({ kind: 'group', groupId: groupParam });
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [groupParam, groupsQuery.data]);

  // A chosen group that no longer exists (deleted elsewhere) is not silently turned into anything.
  const groupGone = audience.kind === 'group' && audience.groupId !== null && groupsQuery.data !== null
    && !groups.some((g) => g.id === audience.groupId);
  const groupUnusable = audience.kind === 'group' && audience.groupId !== null
    && groups.some((g) => g.id === audience.groupId && (g.archivedAt !== null || !g.ownerSaved));
  const [groupGoneSeen, setGroupGoneSeen] = useState(false);
  useEffect(() => {
    if (groupGone) { setAudience({ kind: null, groupId: null }); setGroupGoneSeen(true); }
  }, [groupGone]);
  // The group was deleted: nothing is chosen for the owner, and they are told why (S-3).
  const showGroupGone = (serverGroupGone || groupGoneSeen) && !audienceComplete(audience);

  const unlock = async () => {
    if (!broadcastId || unlocking) return;
    setUnlocking(true);
    try { await api(`/api/broadcasts/${broadcastId}/send-lock`, { method: 'DELETE' }); setLockedAt(null); toast(he.composerFt2.unlocked);
      lockedRef.current = stepActive;
      if (lastSavedRef.current === null) void saveAndLint();   // written before the lock was known here
    }
    catch (err) { toast(codeOf(err) === 'owner_only' ? he.sendModal.ownerOnly : he.errors.generic); }
    finally { setUnlocking(false); }
  };

  // The address names the draft that is open, so a reload (or "back") finds these words and not an empty page or a deleted draft.
  useEffect(() => {
    if (broadcastId === null || isStep || searchParams.get('draft') === broadcastId) return;
    openedRef.current = true;
    setSearchParams((p) => { const n = new URLSearchParams(p); n.set('draft', broadcastId); return n; }, { replace: true });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [broadcastId]);

  const keepAsNew = () => {
    if (idRef.current === null) return chainRef.current;   // already on its way
    const old = unsavedKey(who, idRef.current, pageId);
    idRef.current = null; lastSavedRef.current = null; serverDesignedRef.current = false; serverSubjectBRef.current = null;
    versionRef.current = null; unansweredRef.current = null; conflictRef.current = false; clientKeyRef.current = newClientKey();
    if (stash()) dropUnsaved(old);
    setBroadcastId(null); setServerLint(null); setHasPreview(false); setGone(false); setTrouble(null); setStoredName(null);
    return saveAndLint();
  };
  const keepCopy = async () => { await keepAsNew(); if (idRef.current) toast(hw.conflict.copied); };
  const loadNewer = async () => { if (idRef.current) await openDraft(idRef.current, currentKey()); };
  /** Signed in again, or back in this business: what waited is saved. */
  const goOn = () => { setSigningIn(false); setTrouble(null); if (openedRef.current || !draftParam) void saveNow.current(); };
  // Whatever was refused, a save or a list: the words are put aside in this browser, and the question comes up here.
  useOwnSignIn(() => { stash(); setTrouble((was) => was ?? 'expired'); setSigningIn(true); });
  const comeBack = async () => { if (await returnHere()) goOn(); else toast(hw.business.failed); };
  /** A message of an automation has one place, so there is no copy to keep: the owner may put theirs over the newer one. */
  const putMineOver = async () => {
    try {
      versionRef.current = (await api<BroadcastReview>(`/api/broadcasts/${idRef.current}/review`)).contentVersion;
      conflictRef.current = false; setTrouble(null);
      await saveAndLint();
    } catch { toast(he.errors.generic); }
  };

  const changeAudience = (next: AudienceChoice) => setAudience(next);

  // ---------------------------------------------------------------------------------------------
  // Insert file (§2.4 item 4)
  // ---------------------------------------------------------------------------------------------

  const insertFileBlock = async (fileId: string) => {
    try {
      if (latest.current.mode === 'designed') {
        const facts = await fileFacts(fileId);
        if (!facts) { toast(he.errors.generic); return; }
        history.set(addBlock(history.designRef.current ?? emptyDesign(look), newBlock('file', facts)));
      } else {
        const detail = await api<{ file: FileDetail }>(`/api/files/${fileId}`);
        const address = detail.file.paths.requestAddress?.address;
        if (!address) { toast(he.errors.generic); return; }
        const block = buildComposerFileBlock({
          id: fileId, name: detail.file.name, sizeBytes: detail.file.sizeBytes, requestAddress: address,
        });
        setBody((prev) => (prev.trim() === '' ? block : `${prev}\n\n${block}`));
      }
      setFilePickerOpen(false);
    } catch { toast(he.errors.generic); }
  };

  // ---------------------------------------------------------------------------------------------
  // Designed <-> plain text, and starting points
  // ---------------------------------------------------------------------------------------------

  const withLabel = (s: string) => (commercialLabel ? `[${he.composer.advertisingPrefix}] ${s}`.trim() : s);

  /** Text in, the same words out as blocks. Nothing is stored until the ordinary autosave. */
  const convert = async () => {
    if (converting) return;
    if (body.trim() === '') { setMode('designed'); return; }
    setConverting(true);
    try {
      const out = await api<{ design: EmailDesign }>('/api/design/from-text', { method: 'POST', body: { subject: withLabel(subject), bodyText: body } });
      const blocks = await Promise.all(out.design.blocks.map(async (b) => {
        if (b.type !== 'file') return b;
        const facts = await fileFacts(b.fileId).catch(() => null);
        return facts ? { ...b, ...facts } : b;
      }));
      history.reset({ ...out.design, blocks });
      setMode('designed');
      toast(heD.mode.converted);
    } catch { toast(heD.mode.convertFailed); }
    finally { setConverting(false); }
  };

  const chooseMode = (next: Mode) => {
    if (next === mode) return;
    if (next === 'designed') { void convert(); return; }
    if (!design || design.blocks.length === 0) { setMode('text'); return; }
    setToText({ replaceWith: null });
  };

  /** The design goes; the words stay. `replaceWith` is a text template chosen over a design. */
  const confirmToText = async () => {
    const target = toText;
    if (!target) return;
    setToText(null);
    if (saveTimerRef.current) clearTimeout(saveTimerRef.current);
    const current = history.designRef.current;
    let words = target.replaceWith ?? designText(current);
    if (idRef.current) {
      await saveAndLint();
      if (serverDesignedRef.current) {
        // The server's text has only the finished blocks, so with a half-written one the words come from here.
        const half = current !== null && incompleteBlocks(current).some(hasOwnWords);
        try {
          await chainRef.current;
          if (lastSavedRef.current !== currentKey()) throw new Error('not saved');
          const plain = { design: null, unfinished: null, ...(target.replaceWith !== null || half ? { bodyText: words } : {}) };
          let draft: DraftBroadcast;
          try { draft = answered(await patchDraft(idRef.current, plain)); } catch (err) {
            // It may have arrived: the design on screen is saved over it, not taken for already saved.
            unansweredRef.current = { id: idRef.current, key: 'plain', body: plain }; lastSavedRef.current = null;
            throw err;
          }
          words = draft.bodyText;
          versionRef.current = draft.contentVersion ?? null;
          serverDesignedRef.current = false;
          setHasPreview(false);
        } catch { toast(heD.mode.toTextFailed); return; }
      }
    }
    history.reset(null);
    setRefused(null);
    setBody(words);
    setMode('text');
  };

  const applyDesign = (next: EmailDesign, nextSubject: string) => {
    const had = (history.designRef.current?.blocks.length ?? 0) > 0;
    history.set(next);
    setMode('designed');
    if (subject.trim() === '') setSubject(commercialLabel ? stripSubjectLabel(nextSubject) : nextSubject);
    setGalleryOpen(false);
    if (had) toast(heD.gallery.replaced);
  };
  const pickGallery = (item: GalleryItem) => applyDesign(structuredClone(item.design), item.subject);
  const pickTemplate = (t: TemplateView) => {
    if (t.design) { applyDesign(structuredClone(t.design), t.subject); return; }
    setGalleryOpen(false);
    if (subject.trim() === '') setSubject(commercialLabel ? stripSubjectLabel(t.subject) : t.subject);
    if ((history.designRef.current?.blocks.length ?? 0) > 0) setToText({ replaceWith: t.bodyText });
    else { setBody(t.bodyText); setMode('text'); }
  };
  const startBlank = () => applyDesign(emptyDesign(look), subject);

  const openName = (field: 'subject' | 'subjectB' | 'body', el: HTMLInputElement | HTMLTextAreaElement | null) => {
    const value = field === 'subject' ? subject : field === 'subjectB' ? subjectB ?? '' : body;
    nameSpot.current = { start: el?.selectionStart ?? value.length, end: el?.selectionEnd ?? value.length };
    setNamingFor(field);
  };
  const insertName = (token: string) => {
    const { start, end } = nameSpot.current;
    const at = (v: string) => insertAt(v, start, end, token).value;
    if (namingFor === 'subject') setSubject(at); else if (namingFor === 'subjectB') setSubjectB((v) => at(v ?? '')); else setBody(at);
    setNamingFor(null);
  };
  const closeName = useCallback(() => setNamingFor(null), []);
  const closeFiles = useCallback(() => setFilePickerOpen(false), []);
  const closeGallery = useCallback(() => setGalleryOpen(false), []);
  const closeToText = useCallback(() => setToText(null), []);
  const closeSaveAs = useCallback(() => setSaveAsOpen(false), []);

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

  const designWords = mode === 'designed' ? designText(design) : body;
  const conditional = mode === 'designed' && design && design.blocks.length > 0 ? {
    onlyConditional: onlyConditional(design),
    missingGroup: groupsQuery.data !== null && design.blocks.some((b) => b.showTo !== null && !groups.some((g) => g.id === b.showTo!.groupId)),
  } : undefined;
  const localItems = localLint({
    subject: fullSubject, body: designWords, commercialLabel, senderIdentityLine: identityLine, subjectB, fieldKeys,
    ...(conditional ? { conditional } : {}),
  });

  // An editor cannot open the settings, so they get the words without the link.
  const lintItems: LintItem[] = (serverLint ? serverLint.findings.map(findingToLintItem) : localItems).map(({ to, ...i }) => (to && owner ? { ...i, to } : i));

  const footer = useMemo(() => {
    const core = (settings.data?.unsubscribeCore ?? '')
      .replace('{unsubscribeAddress}', `cust-${me.tenant.slug}+unsub-<${message.eachRecipient}>@…`);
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
  const showPicker = !isStep && (hasGroups || serverGroupGone || groupGoneSeen);
  const audienceOk = !showPicker || (audienceComplete(audience) && !groupUnusable);
  /** On a phone the editor and the preview share the place. */
  const goToWords = (text: string) => { setPane('edit'); setJump((j) => ({ text, n: (j?.n ?? 0) + 1 })); };
  const readOnly = reopenedPaused || locked || stepActive || opening;
  // Not in what is sent, so it holds the send and the test.
  const incomplete = mode === 'designed' && design !== null && incompleteBlocks(design).length > 0;
  // "Back to the automation" is how a message there is finished, so it saves first. What cannot be saved is said, not dropped.
  const leaveStep = (e: MouseEvent) => {
    if (readOnly || (!editPending && saveState !== 'error' && saveState !== 'saving')) return;
    e.preventDefault();
    if (saveTimerRef.current) clearTimeout(saveTimerRef.current);
    void (async () => {
      setEditPending(false);
      if (await persist() === null) { toast(he.composer.draftSaveFailed); return; }
      navigate(`/automations/${automationId}`);
    })();
  };
  const emptyMessage = mode === 'designed' && !(design?.blocks.some(isContentBlock) ?? false);
  const canSend = broadcastId !== null && serverLint !== null && serverLint.sendable
    && (serverLint.warnings.length === 0 || acknowledged)
    && !gone && saveState !== 'saving' && !lintBusy && !editPending && audienceOk && resumable
    && !incomplete && !emptyMessage && saveState !== 'error';

  const handover: Handover = { ready: handed.version === versionRef.current && lastSavedRef.current === currentKey() ? handed.ready : null, returned: handed.returned };
  const onHandover = (next: Handover) => setHanded({ ...next, version: versionRef.current });
  // From the bell: the owner lands in the review itself, once the check says it can be sent.
  const straight = owner && canSend && handover.ready !== null && searchParams.get('review') === '1';
  straightRef.current = straight;
  const readyReason = broadcastId === null ? (incomplete ? heD.issues.incompleteOne : he.composer.emptyDisabledReason)
    : incomplete ? heD.issues.incompleteOne : emptyMessage ? heD.issues.emptyMessage
    : subject.trim() === '' || (mode === 'text' && body.trim() === '') ? firstHour.handover.errors.draft_unfinished
    : saveState === 'saving' || editPending ? he.composer.draftSaving
    : gone || trouble !== null || saveState === 'error' ? he.composer.draftSaveFailed : locked ? he.composerFt2.locked
    : lintBusy || serverLint === null ? he.composer.lintChecking : null;

  const disabledReason = broadcastId === null
    ? incomplete ? heD.issues.incompleteOne : he.composer.emptyDisabledReason
    : incomplete ? heD.issues.incompleteOne
    : emptyMessage ? heD.issues.emptyMessage
    : trouble === 'conflict' ? hw.save.conflict : trouble === 'expired' ? hw.save.expired : trouble === 'other' ? hw.save.other : trouble === 'business' ? hw.save.business : saveState === 'error' ? (locked ? hw.save.locked : he.composer.draftSaveFailed)
    : !resumable ? (pause?.continuesSameList ? he.pausedBroadcast.ownerInactiveWaiting(pause.remaining) : he.pausedBroadcast.notResumable(pause?.received ?? 0))
    : saveState === 'saving' || editPending ? he.composer.draftSaving
      : !audienceOk ? he.audience.help
        : lintBusy ? he.composer.lintChecking
        : serverLint === null ? he.composer.lintNotRunYet
          : serverLint.blocking.length > 0 ? he.composer.sendDisabledReason
            : serverLint.warnings.length > 0 && !acknowledged ? hw.check.tick
              : he.composer.lintNotRunYet;

  const onScheduled = (outcome: Extract<ScheduleOutcome, { ok: true }>) => {
    toast(secondsUntil(outcome.sendAt) <= LEAVING_SECONDS ? he.composer.leaving : he.composer.scheduled);
    navigate(`/broadcasts/${idRef.current}`, { state: { sendAt: outcome.sendAt } });
  };

  // A lint, labelling or billing refusal is the composer rail's to show (compose.ts returns it as
  // a value, not a throw): re-render the bar from the FRESH result, release the modal (and with it
  // the draft lock), and name the cause. Audience refusals never leave the modal: it re-reads.
  const onRefused = (outcome: Extract<ScheduleOutcome, { ok: false }>) => {
    if (outcome.lint) setServerLint(outcome.lint);
    setSendOpen(false);
    toast(REFUSAL_TEXT[outcome.reason] ?? he.composer.scheduleFailed);
  };

  /** The modal changed the audience: save it on the draft now (no debounce), and re-lint. */
  const onAudienceChangeFromModal = async (next: AudienceChoice) => {
    setAudience(next);
    await saveAndLint(next);
  };

  const hasContent = mode === 'designed' ? (design?.blocks.length ?? 0) > 0 || subject.trim() !== '' : subject.trim() !== '' || body.trim() !== '';
  const testReason = incomplete ? heD.issues.incompleteOne
    : broadcastId === null || editPending || saveState === 'saving' || emptyMessage ? he.composerFt2.saveBeforeTest : undefined;
  // Words the server does not have. Inside the app a save on its way is let finish; a failed one is asked about.
  const mayLose = !readOnly || (locked && saveState === 'error');
  const atRisk = mayLose && (editPending || saveState === 'saving' || saveState === 'error');
  // A session that ended while everything was already saved takes nothing with it.
  const failed = mayLose && (saveState === 'error' || (trouble !== null && (trouble !== 'expired' || atRisk)));
  atRiskRef.current = atRisk;
  const trySave = async () => { await saveNow.current(); await chainRef.current; return lastSavedRef.current === currentKey(); };

  const steps: StepsView = {
    content: ((missing: string | null) => ({ done: missing === null, missing }))(
      subject.trim() === '' ? 'no_subject' : incomplete ? 'unfinished' : (mode === 'text' ? body.trim() === '' : emptyMessage) ? 'empty'
        : lintItems.some((i) => i.severity === 'block') ? 'blocked' : null),
    audience: ((missing: string | null) => ({ done: missing === null, missing }))(
      showGroupGone ? 'group_gone' : groupUnusable ? 'group_unusable' : !audienceOk ? 'unchosen' : active === 0 ? 'nobody' : null),
    send: { ready: false, warnings: acknowledged ? 0 : serverLint?.warnings.length ?? 0 },
  };
  steps.send.ready = steps.content.done && steps.audience.done;

  const audienceSection = isStep ? null : (
    /* AC-S4 / AC-B1 as UI: read-only, first thing on the screen, no control at all. */
    <section className="section step-target" id={stepAnchor('audience')} tabIndex={-1} aria-label={he.composer.recipients}>
      <h2 className="section__title">{he.composer.recipients}</h2>
      {showPicker ? (
        <AudiencePicker
          groups={groups} value={audience} onChange={changeAudience} activeTotal={active}
          disabled={locked || audienceFixed}
          groupProblem={groupUnusable ? 'unusable' : null}
        />
      ) : (
        <>
          <p className="composer__recipients">
            {he.interpolate(he.composer.recipientsCount, { n: formatNumber(active) }).join('')}
          </p>
          <p className="composer__excluded">
            {he.interpolate(he.composer.recipientsExcluded, { n: formatNumber(pending) }).join('')}
          </p>
        </>
      )}
    </section>
  );

  const subjectField = (field: 'subject' | 'subjectB') => (
    <div className="composer__subject">
      {commercialLabel ? (
        // A locked, non-editable chip: the owner types AFTER it (§2.4).
        <span className="subject-prefix">[{he.composer.advertisingPrefix}]</span>
      ) : null}
      <TextField
        label={field === 'subject' ? he.composer.subject : heD.subjectB.label}
        help={field === 'subject' ? (commercialLabel ? he.composer.advertisingHelp : undefined) : heD.subjectB.help}
        value={field === 'subject' ? subject : subjectB ?? ''}
        readOnly={readOnly}
        onChange={(e) => (field === 'subject' ? setSubject : setSubjectB)(e.currentTarget.value)}
      />
      {readOnly ? null : (
        <button
          type="button" className="btn btn--quiet btn--sm composer__name"
          aria-label={`${heD.rich.name}: ${field === 'subject' ? he.composer.subject : heD.subjectB.label}`}
          onClick={(e) => openName(field, e.currentTarget.parentElement!.querySelector('input'))}
        >{heD.rich.name}</button>
      )}
    </div>
  );

  const subjects = (
    <div className="subjects">
      {subjectField('subject')}
      {isStep ? null : (
        <>
          <label className="check-line">
            <input type="checkbox" checked={subjectB !== null} disabled={readOnly} onChange={(e) => setSubjectB(e.currentTarget.checked ? '' : null)} />
            <span>{heD.subjectB.toggle}</span>
          </label>
          {subjectB !== null ? subjectField('subjectB') : null}
        </>
      )}
    </div>
  );

  const saveLine = (
    <p className="footnote save-line" role={trouble === null ? "status" : undefined}>
      {trouble === 'offline' ? (kept ? hw.save.offline : hw.save.offlineOnly)
        : trouble === 'expired' ? (atRisk ? hw.save.expired : hw.signIn.ended)
        : trouble === 'other' ? hw.save.other
        : trouble === 'business' ? hw.save.business
        : trouble === 'conflict' ? hw.save.conflict
        : saveState === 'saving' ? he.composer.draftSaving
        : saveState === 'saved' ? (incomplete && design !== null ? hw.save.savedUnfinished(incompleteBlocks(design).length) : hw.save.saved)
          : saveState === 'error' && locked ? hw.save.locked
          : saveState === 'error' ? `${he.composer.draftSaveFailed}${refused ? ` ${refused.message}` : ''}` : null}
      {/* Refused, and nothing tries again by itself: the way to is here. */}
      {saveState === 'error' && trouble === null && !readOnly && !gone
        ? <> <Button variant="text" size="sm" onClick={() => void saveNow.current()}>{hw.save.retry}</Button></> : null}
    </p>
  );

  const troubleStrip = trouble === null ? null : trouble === 'conflict' ? (
    <InfoStrip tone="warn">
      <p role="alert"><strong>{hw.conflict.title}</strong> {hw.conflict.body}</p>
      <p className="strip-actions">
        {isStep ? <Button variant="secondary" size="sm" onClick={() => void putMineOver()}>{hw.conflict.replace}</Button>
          : <Button variant="secondary" size="sm" onClick={() => void keepCopy()}>{hw.conflict.keepCopy}</Button>}
        <Button variant="secondary" size="sm" onClick={() => void loadNewer()}>{hw.conflict.loadNewer}</Button>
      </p>
      <p>{hw.conflict.loadNewerNote}</p>
    </InfoStrip>
  ) : trouble === 'business' ? (
    <InfoStrip tone="warn">
      <p role="alert">{kept ? hw.business.kept : hw.save.business}</p>
      <p><Button variant="secondary" size="sm" onClick={() => void comeBack()}>{hw.business.back}</Button></p>
    </InfoStrip>
  ) : trouble === 'expired' || trouble === 'other' ? (
    <InfoStrip tone="warn">
      <p role="alert">{trouble === 'other' ? hw.save.other : atRisk ? hw.save.expired : hw.signIn.ended}</p>
      <p><Button variant="secondary" size="sm" onClick={() => setSigningIn(true)}>{hw.signIn.open}</Button></p>
    </InfoStrip>
  ) : (
    <InfoStrip tone="warn">
      <p role="status">{kept ? hw.save.offline : hw.save.offlineOnly}</p>
      <p><Button variant="secondary" size="sm" loading={saveState === 'saving'} onClick={() => void saveNow.current()}>{hw.save.retry}</Button></p>
    </InfoStrip>
  );
  // A message that was never saved is put back only into an empty page: into one with words, or into a draft, it would write over them.
  const offer = readOnly || trouble !== null ? undefined
    : found.find((f) => (broadcastId === null ? !worthKeeping() : f.value.baseVersion !== null));

  return (
    <>
      <LeaveGuard active={failed} closing={atRisk} kept={kept} trySave={trySave} />
      <SignInAgain open={signingIn} other={trouble === 'other'} kept={kept} onClose={() => setSigningIn(false)}
        onDone={goOn} />
      {isStep ? <p><Link to={`/automations/${automationId}`} onClick={leaveStep} className="btn btn--text btn--sm">{heD.step.back}</Link></p> : null}
      <ScreenHeader
        title={isStep ? heD.step.title : he.composer.title}
        chip={aiAssisted ? <span className="chip-neutral">{he.broadcasts.assistantChip}</span> : undefined}
        actions={(
          <>
            {hasContent
              ? <Button variant="secondary" onClick={() => setSaveAsOpen(true)}>{he.tmpl.saveAs}</Button>
              : <Button variant="secondary" disabled disabledReason={he.tmpl.saveAsNothing}>{he.tmpl.saveAs}</Button>}
            <TestSendButton source="draft" sourceId={broadcastId} disabledReason={testReason} />
          </>
        )}
      />
      {isStep ? null : <ComposerGuide draftId={gone ? null : broadcastId} storedName={storedName} steps={steps} goTo={searchParams.get('step')} />}
      {gone ? (
        <InfoStrip tone="warn">
          <p role="alert"><strong>{hc.composerGone.title}</strong> {hc.composerGone.body}</p>
          <p><Button variant="secondary" size="sm" onClick={() => void keepAsNew()}>{hc.composerGone.keep}</Button></p>
        </InfoStrip>
      ) : null}
      {troubleStrip}
      {broadcastId !== null && !isStep && !gone ? <HandoverStrip id={broadcastId} handover={handover} owner={owner} onReview={canSend ? () => setSendOpen(true) : null} onChange={onHandover} /> : null}
      {offer ? (
        <InfoStrip tone="info">
          <p role="status">{(broadcastId === null ? hw.restore.foundNew : hw.restore.found)(formatDateTime(offer.value.at))}{offer.value.subject.trim() === '' ? null : <> <UserText value={hw.restore.subject(offer.value.subject)} /></>}</p>
          <p className="strip-actions">
            <Button variant="secondary" size="sm" onClick={() => void restoreFound(offer)}>{hw.restore.use}</Button>
            <Button variant="text" size="sm" onClick={() => dropFound(offer.key)}>{hw.restore.drop}</Button>
          </p>
        </InfoStrip>
      ) : null}
      {pause ? (
        <InfoStrip tone="warn">
          <p><strong>{he.pausedBroadcast.reopenedNotice}</strong></p>
          <p role="status">{pause.label}</p>
          {sentCount !== null ? <p>{he.pausedBroadcast.sentLine(sentCount)}</p> : null}
          {pause.resumable
            ? <p>{pause.continuesSameList ? he.pausedBroadcast.continueSteps : he.pausedBroadcast.resumeSteps}</p>
            : <p>{pause.continuesSameList
              ? he.pausedBroadcast.ownerInactiveWaiting(pause.remaining)
              : he.pausedBroadcast.notResumable(pause.received)}</p>}
        </InfoStrip>
      ) : null}
      {showGroupGone ? <InfoStrip tone="warn"><p role="status">{he.composerFt2.groupGone}</p></InfoStrip> : null}
      {locked ? (
        <InfoStrip tone="warn">
          <p role="status">{he.composerFt2.locked}</p>
          <p hidden={!owner}><Button variant="secondary" size="sm" loading={unlocking} onClick={() => void unlock()}>{he.composerFt2.unlock}</Button></p>
        </InfoStrip>
      ) : null}
      {openFailed && trouble !== 'expired' ? <InfoStrip tone="warn"><p role="alert">{he.composerFt2.openDraftFailed}</p></InfoStrip> : null}
      {isStep ? <InfoStrip tone={stepActive ? 'warn' : 'info'}><p>{stepActive ? heD.step.active : heD.step.note}</p></InfoStrip> : null}

      <div className="step-target" id={stepAnchor('content')} tabIndex={-1} role="group" aria-label={hc.steps.part(hc.steps.content)}>
        <ModeChoice value={mode} onChange={chooseMode} disabled={readOnly || converting} />
      </div>

      {mode === 'designed' ? (
        <>
          <div className="studio__meta">
            {audienceSection}
            {subjects}
          </div>
          <div className="studio" data-pane={pane}>
            <div className="studio__tabs">
              <Toggle label={heD.preview.views} value={pane} onChange={setPane} options={[['edit', heD.preview.editTab], ['preview', heD.preview.previewTab]]} />
            </div>
            <div className="studio__edit">
              <DesignEditor history={history} groups={choosableGroups(groups)} errors={refused?.blocks ?? {}} disabled={readOnly} jump={jump} onOpenGallery={() => setGalleryOpen(true)} />
              {saveLine}
              <ScreenLink to="/settings/business" className="btn btn--text btn--sm">{he.composer.editSignature}</ScreenLink>
            </div>
            <div className="studio__preview">
              <PreviewPane
                base={hasPreview && broadcastId !== null ? `/api/broadcasts/${broadcastId}/preview` : null}
                version={previewVersion} design={design} bodyText={serverText} groups={groups}
                note={editPending || saveState === 'saving' ? heD.preview.updating : null}
              />
            </div>
          </div>
        </>
      ) : (
      <div className="composer">
        <div className="composer__pane">
          {audienceSection}
          {subjects}

          <TextArea
            label={he.composer.body}
            rows={14}
            value={body}
            readOnly={readOnly}
            onChange={(e) => setBody(e.currentTarget.value)}
          />

          {/* The absence of an image button is the cheapest filter-safety control we have (§2.4). */}
          <div className="composer__inserts">
            {readOnly
              ? <Button variant="secondary" size="sm" disabled disabledReason={he.composerFt2.lockedField}>{he.composer.addFile}</Button>
              : (
                <>
                  <Button variant="secondary" size="sm" onClick={() => setFilePickerOpen(true)}>
                    {he.composer.addFile}
                  </Button>
                  <Button variant="quiet" size="sm" onClick={(e) => openName('body', e.currentTarget.closest('.composer__pane')!.querySelector('textarea'))}>{heD.rich.name}</Button>
                </>
              )}
          </div>

          {readOnly || (body.trim() === '' && subject.trim() === '') ? null : (
            <div className="convert-card">
              <Button variant="secondary" loading={converting} onClick={() => void convert()}>{heD.mode.convert}</Button>
              <p>{heD.mode.convertHelp}</p>
            </div>
          )}

          {saveLine}

          <Section title={he.composer.footerPreview}>
            <pre className="paste-block paste-block--compact" dir="rtl" lang="he">{footer}</pre>
            <ScreenLink to="/settings/business" className="btn btn--text btn--sm">{he.composer.editSignature}</ScreenLink>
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
              fieldKeys={fieldKeys}
            />
          )}
        </div>
      </div>
      )}

      {/* Always visible, including clean (§4.12), and the disabled send states its reason. */}
      <div className="composer__footer step-target" id={stepAnchor('send')} tabIndex={-1} role="group" aria-label={hc.steps.part(hc.steps.send)}>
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
        <LintBar note={broadcastId === null && !hasContent ? hw.check.waiting : serverLint === null || lintBusy || editPending ? hw.check.running : null} items={hasContent || broadcastId !== null ? lintItems : []} acknowledged={acknowledged} onAcknowledge={setAcknowledged} onSample={mode === 'designed' && !readOnly ? goToWords : undefined} />
        {isStep ? <Link to={`/automations/${automationId}`} onClick={leaveStep} className="btn btn--primary btn--md composer__done">{heD.step.back}</Link> : !owner ? (
          <div className="composer__handover">
            {handover.ready ? <span className="chip-neutral chip-neutral--warn">{firstHour.handover.chip}</span>
              : <ReadyButton id={broadcastId} version={versionRef.current} reason={readyReason} onChange={onHandover} />}
            <p className="footnote">{firstHour.handover.help}</p>
          </div>
        ) : canSend ? (
          <Button variant="primary" onClick={() => setSendOpen(true)}>{he.composer.send}</Button>
        ) : (
          <Button variant="primary" disabled disabledReason={disabledReason}>{he.composer.send}</Button>
        )}
      </div>

      {/* The file picker (§2.4 item 4) — insert an already-uploaded file's block. */}
      <FilePickerDialog open={filePickerOpen} onClose={closeFiles} onPick={(id) => void insertFileBlock(id)} />
      <NameDialog open={namingFor !== null} onClose={closeName} onInsert={insertName} />
      <GalleryDialog open={galleryOpen} onClose={closeGallery} onPick={pickGallery} onBlank={startBlank} onTemplate={pickTemplate} />
      <Modal
        open={toText !== null} title={heD.mode.toTextTitle} onClose={closeToText}
        footer={(
          <>
            <Button variant="secondary" onClick={closeToText}>{heD.mode.toTextKeep}</Button>
            <Button variant="destructive" onClick={() => void confirmToText()}>{heD.mode.toTextConfirm}</Button>
          </>
        )}
      >
        <p>{heD.mode.toTextBody}</p>
      </Modal>

      {/* The send confirmation (§2.4, B4): rendered from the server's review and bound to its digest. */}
      {broadcastId !== null && !isStep ? (
        <SendModal
          open={sendOpen} broadcastId={broadcastId} groups={groups} activeTotal={active}
          ownerEmail={me.tenant.ownerEmail} displayName={me.tenant.displayName}
          assistantOn={assistantEnabled(me)} audienceFixed={audienceFixed}
          lintWarned={serverLint?.status === 'warn'}
          acknowledgeWarnings={(serverLint?.warnings.length ?? 0) > 0 && acknowledged}
          onAudienceChange={onAudienceChangeFromModal}
          onClose={() => setSendOpen(false)} onScheduled={onScheduled} onRefused={onRefused}
        />
      ) : null}

      <SaveAsTemplateDialog open={saveAsOpen} subject={subject} body={mode === 'text' ? body : ''} design={mode === 'designed' ? design : null} onClose={closeSaveAs} />
    </>
  );
}
