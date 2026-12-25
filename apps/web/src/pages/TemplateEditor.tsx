/**
 * apps/web/src/pages/TemplateEditor.tsx — `/broadcasts/templates/new` and `/:id` (doc 21 §9.4,
 * visual 23 §7.5): designed blocks (without files or group conditions) or plain text. In the text form
 * the footer every send appends is shown as a LOCKED block outside the editable body; a designed
 * template shows it inside the server's own preview, which follows the editing before anything is saved.
 *
 * Save is the lint gate (PRD): the server refuses a template that carries a file block, the
 * opt-out line, the label or the sender identity, or that has a blocking lint finding, and each of
 * those is its own sentence here. An assistant draft is saved with the digest of exactly what the
 * owner is looking at (`POST /:id/save`); a stale digest (409 `content_changed`) reloads the
 * screen from the server and says nothing was saved.
 */
import { useCallback, useEffect, useRef, useState, type FormEvent } from 'react';
import { Link, useNavigate, useParams, useSearchParams } from 'react-router-dom';
import { ScreenLink } from '../components/refused.tsx';
import { Button, EmptyState, ErrorState, Loading, Modal, TextArea, TextField } from '../components/primitives.tsx';
import { InfoStrip, ScreenHeader } from '../components/status.tsx';
import { TestSendButton } from '../components/testSend.tsx';
import {
  FindingList, LockedFooter, RefusalStrip, templateRefusal, type TemplateRefusal,
} from '../components/templateParts.tsx';
import { LeaveGuard } from '../components/LeaveGuard.tsx';
import { DesignEditor, type Jump } from '../components/designer/DesignEditor.tsx';
import { designRefusal, type DesignRefusal } from '../components/designer/designErrors.ts';
import { GalleryDialog } from '../components/designer/GalleryDialog.tsx';
import { ModeChoice, type Mode } from '../components/designer/ModeChoice.tsx';
import { useBrand } from '../components/designer/useBrand.ts';
import { PreviewPane } from '../components/designer/PreviewPane.tsx';
import { useDesignHistory } from '../components/designer/useDesignHistory.ts';
import { main as he } from '../i18n/index.ts';
import { designer as heD } from '../i18n/index.ts';
import { designText, emptyDesign, incompleteBlocks, saveable } from '../lib/design.ts';
import { api, ApiError, type EmailDesign, type GalleryItem, type SettingsView, type TemplateList, type TemplateSaved, type TemplateView } from '../lib/api.ts';
import { codeOf, describeRemoved, removeFileBlocks } from '../lib/ft2.ts';
import { useQuery, useToast } from '../lib/hooks.tsx';

type Loaded = { template: TemplateView; footerPreview: string };

export function TemplateEditorScreen() {
  const { id } = useParams();
  const isNew = id === undefined;
  const navigate = useNavigate();
  const toast = useToast();

  const [loaded, setLoaded] = useState<Loaded | null>(null);
  const [loadState, setLoadState] = useState<'loading' | 'ready' | 'missing' | 'error'>(isNew ? 'ready' : 'loading');
  const [name, setName] = useState('');
  const [subject, setSubject] = useState('');
  const [body, setBody] = useState('');
  const [mode, setMode] = useState<Mode>(isNew ? 'designed' : 'text');
  const history = useDesignHistory();
  const { look } = useBrand();
  const design = history.design;
  const [refused, setRefused] = useState<DesignRefusal | null>(null);
  const [jump, setJump] = useState<Jump | null>(null);
  // `?designs=1`: "a template from a ready design" on the list of templates.
  const [params] = useSearchParams();
  const [galleryOpen, setGalleryOpen] = useState(isNew && params.get('designs') !== null);
  const [dropping, setDropping] = useState(false);
  const [refusal, setRefusal] = useState<TemplateRefusal | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [newCtx, setNewCtx] = useState<{ footerPreview: string; senderIdentificationConfigured: boolean } | null>(null);
  // m-1: the label help is true only while the account's label setting is on (the same read the composer makes).
  const settings = useQuery<SettingsView>('/api/settings');
  const commercialLabel = settings.data?.settings.commercialLabel ?? true;
  const [busy, setBusy] = useState(false);
  const [leaving, setLeaving] = useState(false);
  const inFlight = useRef(false);
  const closeGallery = useCallback(() => setGalleryOpen(false), []);
  const closeDropping = useCallback(() => setDropping(false), []);

  const load = async () => {
    // The sender-line guidance (m-4) and the locked footer come from the list, for a new template AND
    // an existing one: an owner who edits a template with no sender identity is told the same thing.
    const ctx = (async () => {
      try { const l = await api<TemplateList>('/api/templates'); setNewCtx({ footerPreview: l.footerPreview, senderIdentificationConfigured: l.senderIdentificationConfigured }); } catch { /* the footer note stays as before */ }
    })();
    if (isNew) { await ctx; return; }
    setLoadState('loading');
    try {
      const out = await api<Loaded>(`/api/templates/${id}`);
      setLoaded(out);
      setName(out.template.name); setSubject(out.template.subject);
      const stored = out.template.design ?? null;
      history.reset(stored); setMode(stored ? 'designed' : 'text'); setBody(stored ? '' : out.template.bodyText);
      setLoadState('ready');
    } catch (err) {
      setLoadState(err instanceof ApiError && err.isNotFound ? 'missing' : 'error');
    }
  };
  useEffect(() => { void load(); /* eslint-disable-next-line react-hooks/exhaustive-deps */ }, [id]);

  const t = loaded?.template ?? null;
  const storedMode: Mode = t?.design ? 'designed' : 'text';
  const contentDirty = mode === 'designed'
    ? (design?.blocks.length ?? 0) > 0 && JSON.stringify(design) !== JSON.stringify(t?.design ?? null)
    : body !== (t ? (t.design ? '' : t.bodyText) : '');
  const dirty = isNew
    ? (name !== '' || subject !== '' || contentDirty)
    : t !== null && (name !== t.name || subject !== t.subject || mode !== storedMode || contentDirty);

  const afterSave = (saved: TemplateView, warnings: number, replaced = false) => {
    if (replaced) toast(he.interpolate(he.tmpl.replaced, { name: saved.name }).join(''));
    else if (warnings > 0) toast(he.interpolate(he.tmpl.savedWarnings, { name: saved.name, n: warnings }).join(''));
    else toast(he.interpolate(he.tmpl.saved, { name: saved.name }).join(''));
  };

  const save = async (override?: { existingId: string }) => {
    if (inFlight.current) return;
    if (!isNew && !override && !dirty && !t?.assistantDraft) return;
    const current0 = history.designRef.current;
    if (mode === 'designed') {
      if (!current0 || current0.blocks.length === 0) { setRefusal({ code: null, text: heD.issues.emptyMessage, blocking: [], existingId: null }); return; }
      if (incompleteBlocks(current0).length > 0) { setRefusal({ code: null, text: heD.templates.incomplete, blocking: [], existingId: null }); return; }
    }
    inFlight.current = true; setBusy(true); setRefusal(null); setNotice(null); setRefused(null);
    const payload = mode === 'designed' ? saveable(current0) : null;
    try {
      const content = payload
        ? { name, subject, design: payload }
        : { name, subject, bodyText: body, ...(t?.design || override ? { design: null } : {}) };
      let saved: TemplateSaved | null = null;
      let current = t;
      if (override) {
        saved = await api<TemplateSaved>(`/api/templates/${override.existingId}`, { method: 'PATCH', body: content });
        current = saved.template;
      } else if (isNew) {
        saved = await api<TemplateSaved>('/api/templates', { method: 'POST', body: content });
        current = saved.template;
      } else if (dirty) {
        saved = await api<TemplateSaved>(`/api/templates/${id}`, { method: 'PATCH', body: content });
        current = saved.template;
      }
      // An assistant draft becomes the owner's only by an explicit save, bound to what they saw.
      let finalTemplate = current!;
      if (current && current.assistantDraft) {
        const out = await api<{ template: TemplateView }>(`/api/templates/${current.id}/save`, {
          method: 'POST', body: { contentDigest: current.contentDigest },
        });
        finalTemplate = out.template;
      }
      afterSave(finalTemplate, saved?.warnings.length ?? 0, override !== undefined);
      if (isNew || override) navigate(`/broadcasts/templates/${finalTemplate.id}`, { replace: true });
      else await load();
    } catch (err) {
      if (codeOf(err) === 'content_changed') { setNotice(he.tmpl.contentChanged); await load(); }
      else { setRefused(designRefusal(err, payload)); setRefusal(templateRefusal(err)); }
    } finally { inFlight.current = false; setBusy(false); }
  };

  const stripBlocks = () => {
    const a = removeFileBlocks(body);
    const b = removeFileBlocks(subject);
    if (!a.clean || !b.clean) { setRefusal({ code: null, text: he.tmpl.stripFailed, blocking: [], existingId: null }); return; }
    const removed = [...a.removed, ...b.removed];
    setBody(a.text); setSubject(b.text); setRefusal(null);
    setNotice(he.interpolate(he.tmpl.removedNotice, { what: describeRemoved(removed) }).join(''));
  };

  const cancel = () => { if (dirty) setLeaving(true); else navigate('/broadcasts/templates'); };

  const chooseMode = (next: Mode) => {
    if (next === mode) return;
    if (next === 'text') {
      if ((design?.blocks.length ?? 0) > 0) setDropping(true); else setMode('text');
      return;
    }
    if (body.trim() === '') { setMode('designed'); return; }
    void (async () => {
      try {
        const out = await api<{ design: EmailDesign }>('/api/design/from-text', { method: 'POST', body: { subject, bodyText: body } });
        history.reset(out.design); setMode('designed');
      } catch { toast(heD.mode.convertFailed); }
    })();
  };
  const applyDesign = (next: EmailDesign, nextSubject: string) => {
    history.set(next); setMode('designed'); setGalleryOpen(false);
    if (subject.trim() === '') setSubject(nextSubject);
  };
  const pickGallery = (item: GalleryItem) => applyDesign(structuredClone(item.design), item.subject);

  if (loadState === 'loading') return <Loading label={he.shell.loading} />;
  if (loadState === 'missing') {
    return <EmptyState title={he.tmpl.notFound} action={<Link to="/broadcasts/templates" className="btn btn--secondary btn--sm">{he.tmpl.back}</Link>} />;
  }
  if (loadState === 'error') return <ErrorState title={he.errors.loadFailed} onRetry={() => void load()} retryLabel={he.errors.retry} />;

  const testReason = isNew ? he.tmpl.saveFirstTest : dirty ? he.tmpl.saveBeforeTest : undefined;
  const Wrap = mode === 'text' ? 'form' : 'div';
  return (
    <>
      <LeaveGuard active={dirty} kept={false} />
      <p><Link to="/broadcasts/templates" className="btn btn--text btn--sm">{he.tmpl.back}</Link></p>
      <ScreenHeader
        title={isNew ? he.tmpl.titleNew : he.tmpl.titleEdit}
        chip={t?.assistantDraft ? <span className="chip-neutral">{he.tmpl.assistantChip}</span> : undefined}
      />
      {newCtx && newCtx.senderIdentificationConfigured === false ? (
        <InfoStrip tone="warn">
          <p><strong>{he.tmpl.senderMissingTitle}</strong></p>
          <p>{he.tmpl.senderMissingBody}</p>
          <p><ScreenLink to="/settings/business" className="btn btn--secondary btn--sm">{he.tmpl.senderMissingLink}</ScreenLink></p>
        </InfoStrip>
      ) : null}
      <InfoStrip><p>{he.tmpl.mentalModel}</p></InfoStrip>
      {t?.assistantDraft ? <InfoStrip tone="warn"><p>{he.tmpl.assistantNote}</p></InfoStrip> : null}

      <ModeChoice value={mode} onChange={chooseMode} />

      <Wrap className={mode === 'text' ? 'mini-form' : 'template-design'} {...(mode === 'text' ? { onSubmit: (e: FormEvent) => { e.preventDefault(); void save(); } } : {})}>
        <TextField label={he.tmpl.nameLabel} value={name} onChange={(e) => { setName(e.currentTarget.value); setRefusal(null); }} />
        <TextField label={he.tmpl.subjectLabel} help={commercialLabel ? he.tmpl.subjectHelp : undefined} value={subject} onChange={(e) => { setSubject(e.currentTarget.value); setRefusal(null); }} />
        {mode === 'text' ? (
          <>
            <TextArea label={he.tmpl.bodyLabel} rows={12} value={body} onChange={(e) => { setBody(e.currentTarget.value); setRefusal(null); }} />
            <LockedFooter text={loaded?.footerPreview ?? newCtx?.footerPreview ?? null} />
          </>
        ) : (
          <div className="studio studio--template" data-pane="both">
            <div className="studio__edit">
              <DesignEditor history={history} groups={[]} errors={refused?.blocks ?? {}} templateMode jump={jump} onOpenGallery={() => setGalleryOpen(true)} />
            </div>
            <div className="studio__preview">
              <PreviewPane
                base={t?.design ? `/api/templates/${t.id}/preview` : null} version={t?.contentVersion ?? 0}
                design={design} bodyText={t?.design ? t.bodyText : designText(design)} groups={[]}
                unsaved={contentDirty || !t?.design ? { subject } : null}
              />
            </div>
          </div>
        )}
        {mode === 'designed' && !t?.design && (design?.blocks.length ?? 0) === 0 ? <LockedFooter text={loaded?.footerPreview ?? newCtx?.footerPreview ?? null} /> : null}

        {notice ? <InfoStrip><p role="status">{notice}</p></InfoStrip> : null}
        {refusal ? (
          <>
            <RefusalStrip refusal={refusal} />
            {refusal.code === 'template_has_file_block' ? (
              <div><Button variant="secondary" onClick={stripBlocks}>{he.tmpl.stripFileBlocks}</Button></div>
            ) : null}
            {refusal.code === 'template_name_taken' ? (
              <div className="strip-actions">
                {refusal.existingId
                  ? <Button variant="destructive" loading={busy} onClick={() => void save({ existingId: refusal.existingId! })}>{he.tmpl.nameTakenReplace}</Button>
                  : null}
                <Button variant="secondary" onClick={() => setRefusal(null)}>{he.tmpl.nameTakenOther}</Button>
              </div>
            ) : null}
          </>
        ) : null}
        {t && t.lintFindings.length > 0 && !refusal ? <FindingList findings={t.lintFindings} title={he.tmpl.findingsWarnings} onSample={mode === 'designed' ? (text) => setJump((j) => ({ text, n: (j?.n ?? 0) + 1 })) : undefined} /> : null}
        <p className="footnote">{he.tmpl.lintFooter}</p>

        <div className="editor-actions">
          {mode === 'text'
            ? <Button type="submit" variant="primary" loading={busy}>{he.tmpl.save}</Button>
            : <Button variant="primary" loading={busy} onClick={() => void save()}>{he.tmpl.save}</Button>}
          <TestSendButton source="template" sourceId={t?.id ?? null} disabledReason={testReason} />
          <Button variant="quiet" onClick={cancel}>{he.tmpl.cancel}</Button>
        </div>
      </Wrap>

      <GalleryDialog open={galleryOpen} onClose={closeGallery} onPick={pickGallery} onBlank={() => applyDesign(emptyDesign(look), subject)} />
      <Modal
        open={dropping} title={heD.mode.toTextTitle} onClose={closeDropping}
        footer={(
          <>
            <Button variant="secondary" onClick={closeDropping}>{heD.mode.toTextKeep}</Button>
            <Button variant="destructive" onClick={() => { setBody(designText(history.designRef.current)); history.reset(null); setMode('text'); setDropping(false); }}>{heD.mode.toTextConfirm}</Button>
          </>
        )}
      >
        <p>{heD.mode.toTextBody}</p>
      </Modal>

      <Modal
        open={leaving} title={he.tmpl.unsavedTitle} onClose={() => setLeaving(false)}
        footer={(
          <>
            <Button variant="secondary" onClick={() => { setLeaving(false); navigate('/broadcasts/templates'); }}>{he.tmpl.unsavedLeave}</Button>
            <Button variant="primary" loading={busy} onClick={() => { setLeaving(false); void save(); }}>{he.tmpl.unsavedSave}</Button>
          </>
        )}
      >
        <p>{he.tmpl.unsavedTitle}</p>
      </Modal>
    </>
  );
}
