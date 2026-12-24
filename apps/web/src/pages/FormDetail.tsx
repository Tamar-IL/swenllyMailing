/** apps/web/src/pages/FormDetail.tsx: `/subscribers/forms/:id`, one form: writing it, handing it out, and who signed up. */
import { useEffect, useRef, useState } from 'react';
import { Link, useNavigate, useParams, useSearchParams } from 'react-router-dom';
import { FormEditor } from '../components/forms/FormEditor.tsx';
import { FormStatus } from '../components/forms/FormStatus.tsx';
import { SharePanel } from '../components/forms/SharePanel.tsx';
import { SignupsPanel } from '../components/forms/SignupsPanel.tsx';
import { useDraft } from '../components/forms/useDraft.ts';
import { useFormActions } from '../components/forms/useFormActions.tsx';
import { RowMenu } from '../components/campaigns/RowMenu.tsx';
import { Tabs } from '../components/data.tsx';
import { Toggle } from '../components/designer/PreviewPane.tsx';
import { Button, ErrorState, Loading } from '../components/primitives.tsx';
import { InfoStrip, ScreenHeader } from '../components/status.tsx';
import { api } from '../lib/api.ts';
import { formError, formPath, type FormAnswer, type FormView } from '../lib/forms.ts';
import { useMe, useQuery, useToast } from '../lib/hooks.tsx';
import { designer as hd } from '../i18n/index.ts';
import { forms as t } from '../i18n/index.ts';

type Tab = 'edit' | 'share' | 'people';

export function FormDetailScreen() {
  const { id = '' } = useParams();
  const q = useQuery<FormAnswer>(`/api/forms/${id}`);
  // A new form has its own draft and its own window: never the words of the one before it.
  const seen = useRef<{ data: FormAnswer | null; n: number }>({ data: null, n: 0 });
  if (seen.current.data !== q.data) seen.current = { data: q.data, n: seen.current.n + 1 };
  if (q.error) {
    return (
      <>
        <BackLink />
        <ErrorState title={q.error.status === 404 || q.error.status === 400 ? t.page.notFound : t.editor.loadFailed} onRetry={q.refetch} retryLabel={t.editor.reload} />
      </>
    );
  }
  if (!q.data || q.data.form.id !== id) return <Loading label={t.editor.loading} />;
  return <FormPage key={`${id}:${seen.current.n}`} start={q.data.form} reload={q.refetch} />;
}

const BackLink = () => <p className="form-back"><Link to="/subscribers/forms" className="btn btn--text btn--sm">{t.page.back}</Link></p>;

function FormPage({ start, reload }: { start: FormView; reload: () => void }) {
  const owner = useMe().user.role === 'owner';
  const go = useNavigate();
  const toast = useToast();
  const [params, setParams] = useSearchParams();
  const [form, setForm] = useState(start);
  const [publishing, setPublishing] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [pane, setPane] = useState<'edit' | 'preview'>('edit');
  const draft = useDraft(form.id, start, (err) => setError(formError(err)));
  const asked = params.get('tab');
  const tab: Tab = asked === 'share' || asked === 'people' ? asked : owner ? 'edit' : 'share';
  const show = (next: Tab) => { void draft.save(); setParams(next === 'edit' ? {} : { tab: next }, { replace: true }); };
  /** What can be done to it changes its status; the words being written stay as they are. */
  const refresh = () => { void api<FormAnswer>(`/api/forms/${form.id}`).then((r) => setForm((f) => ({ ...r.form, content: f.content })), () => reload()); };
  const { menuOf, change, dialogs } = useFormActions({ onChanged: refresh, onRemoved: () => go('/subscribers/forms'), onCopied: (id) => go(formPath(id)) });
  useEffect(() => { if (draft.state === 'saved') setError(null); }, [draft.state]);

  const live = form.status === 'active' || form.status === 'paused';
  const pending = form.status === 'draft' || form.unpublishedChanges || form.rev !== draft.rev || draft.state !== 'saved';
  const publish = async () => {
    if (publishing) return;
    setPublishing(true); setError(null);
    try {
      if (!(await draft.save())) return;
      const wasDraft = form.status === 'draft';
      const { form: next } = await api<FormAnswer>(`/api/forms/${form.id}/publish`, { method: 'POST', body: { rev: draft.revOf() } });
      setForm(next);
      toast(wasDraft ? t.done.published : next.kind === 'page' ? t.done.updated : t.done.updatedSite);
      if (wasDraft) setParams({ tab: 'share' });
    } catch (err) { setError(formError(err)); } finally { setPublishing(false); }
  };
  const missing = draft.missing.map((m) => t.editor.missing[m] ?? m);
  const saveWord = draft.state === 'saving' ? t.editor.saving : draft.state === 'failed' ? t.editor.failed : draft.state === 'conflict' ? '' : !pending ? '' : live ? t.editor.savedLive : t.editor.saved;
  const label = form.status === 'draft' ? t.editor.publish : t.editor.publishChanges;
  const publishButton = form.status === 'archived' ? null
    : missing.length > 0 ? <Button variant="primary" disabled disabledReason={`${t.editor.missingLead} ${missing.join(', ')}`}>{label}</Button>
    : !pending ? <span className="form-uptodate">{t.editor.upToDate}</span>
    : <Button variant="primary" loading={publishing} onClick={() => void publish()}>{label}</Button>;

  return (
    <>
      <BackLink />
      <ScreenHeader
        title={form.name} chip={<FormStatus status={form.status} />}
        actions={owner ? (
          <>
            {tab === 'edit' && draft.state !== 'conflict' ? <span className="footnote form-save" role="status">{saveWord}</span> : null}
            {form.status === 'paused' ? <Button onClick={() => void change(form, 'resume')}>{t.action.resume}</Button> : null}
            {tab === 'edit' ? publishButton : null}
            <RowMenu label={t.action.more(form.name)} items={menuOf(form)} />
          </>
        ) : undefined}
      />
      <Tabs
        ariaLabel={t.page.tabsLabel} active={tab} onSelect={show}
        items={[...(owner ? [{ key: 'edit' as const, label: t.page.tabs.edit }] : []), { key: 'share', label: t.page.tabs.share }, { key: 'people', label: t.page.tabs.people, count: form.counts.requests }]}
      />
      {form.pausedReason ? <InfoStrip tone="warn"><p>{t.selfPaused.reason[form.pausedReason] ?? form.pausedReason}</p><p>{t.selfPaused.what}</p></InfoStrip> : null}
      {(tab === 'edit' && draft.rev !== start.rev ? [] : form.attention).map((a) => <InfoStrip key={a} tone="warn">{t.list.attention[a] ?? a}</InfoStrip>)}
      {error ? <p className="field__error" role="alert">{error}</p> : null}
      {tab === 'edit' ? (
        <>
          {draft.state === 'conflict' ? <InfoStrip tone="warn"><p role="alert">{t.editor.conflict}</p><p><Button size="sm" onClick={reload}>{t.editor.reload}</Button></p></InfoStrip> : null}
          {form.status === 'archived' ? <InfoStrip>{t.editor.archived}</InfoStrip> : null}
          <div className="form-panes"><Toggle label={hd.preview.views} value={pane} onChange={setPane} options={[['edit', hd.preview.editTab], ['preview', hd.preview.previewTab]]} /></div>
          <FormEditor formId={form.id} draft={draft} pane={pane} />
        </>
      ) : tab === 'share' ? <SharePanel form={form} owner={owner} /> : <SignupsPanel form={form} />}
      {dialogs}
    </>
  );
}
