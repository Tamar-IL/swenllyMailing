/**
 * apps/web/src/pages/Templates.tsx — `/broadcasts/templates` (doc 21 §9.3, visual 23 §7.4).
 *
 * "שימוש" creates a NEW draft from the template (the template is untouched) and opens it in the
 * composer; the audience is chosen there, per §8.5. Delete is a confirm, and says that mail
 * already sent does not change.
 */
import { useCallback, useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { ScreenLink } from '../components/refused.tsx';
import { UserText } from '../lib/bidi.tsx';
import { Button, EmptyState, ErrorState, Loading, Modal } from '../components/primitives.tsx';
import { DataTable, type Column } from '../components/data.tsx';
import { InfoStrip, ScreenHeader } from '../components/status.tsx';
import { BroadcastsSubnav } from '../components/subnav.tsx';
import { TestSendButton } from '../components/testSend.tsx';
import { templateRefusal } from '../components/templateParts.tsx';
import { DesignFrame, estimateHeight } from '../components/designer/DesignFrame.tsx';
import { main as he } from '../i18n/index.ts';
import { designer as heD } from '../i18n/index.ts';
import { api, type DraftBroadcast, type TemplateList, type TemplateView } from '../lib/api.ts';
import { formatDate, plural } from '../lib/format.ts';
import { OwnerOnly, useQuery, useToast } from '../lib/hooks.tsx';

function LintCell({ t }: { t: TemplateView }) {
  if (t.lintStatus === 'pass') return <span className="lint-cell lint-cell--pass">{he.tmpl.lintPass}</span>;
  if (t.lintStatus === 'warn') {
    const n = t.lintFindings.filter((f) => f.severity === 'warn').length || 1;
    return <span className="lint-cell lint-cell--warn">{plural(n, he.tmpl.lintWarn)}</span>;
  }
  return <span className="muted">{he.tmpl.lintUnchecked}</span>;
}

export function TemplatesScreen() {
  const navigate = useNavigate();
  const toast = useToast();
  const list = useQuery<TemplateList>('/api/templates');
  const [deleting, setDeleting] = useState<TemplateView | null>(null);
  const [viewing, setViewing] = useState<TemplateView | null>(null);
  const closeViewing = useCallback(() => setViewing(null), []);
  const [busyId, setBusyId] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const use = async (t: TemplateView) => {
    if (busyId) return;
    setBusyId(t.id); setError(null);
    try {
      const out = await api<{ broadcast: DraftBroadcast }>(`/api/templates/${t.id}/use`, { method: 'POST', body: {} });
      toast(he.tmpl.usedToast);
      navigate(`/broadcasts/new?draft=${out.broadcast.id}`);
    } catch (err) {
      const r = templateRefusal(err);
      setError(r.code === 'template_not_saved' ? r.text : he.tmpl.useFailed);
      setBusyId(null);
    }
  };

  const remove = async () => {
    const target = deleting;
    if (!target || busyId) return;
    setBusyId(target.id);
    try {
      await api(`/api/templates/${target.id}`, { method: 'DELETE' });
      toast(he.tmpl.deleted);
      setDeleting(null);
      list.refetch();
    } catch { setDeleting(null); setError(he.tmpl.deleteFailed); }
    finally { setBusyId(null); }
  };

  const columns: Column<TemplateView>[] = [
    {
      key: 'name', header: he.tmpl.columns.name, primary: true, stackedAs: 'headline',
      cell: (t) => (
        <span className="tmpl-cell">
          <span className="tmpl-thumb" aria-hidden>
            {t.design ? <DesignFrame src={`/api/templates/${t.id}/preview?v=${t.contentVersion}`} width={600} height={estimateHeight(t.design, 600)} title={t.name} thumb />
              : <span className="tmpl-thumb__text" dir="auto">{t.bodyText.slice(0, 160)}</span>}
          </span>
          <span>
          <Link to={`/broadcasts/templates/${t.id}`} className="cell-link"><UserText value={t.name} /></Link>
          {t.design ? <span className="chip-neutral">{heD.templates.designed}</span> : null}
          {t.assistantDraft ? <span className="chip-neutral">{he.tmpl.assistantChip}</span> : null}
          </span>
        </span>
      ),
    },
    { key: 'subject', header: he.tmpl.columns.subject, cell: (t) => <UserText value={t.subject} /> },
    { key: 'lint', header: he.tmpl.columns.lint, stackedAs: 'beneath', cell: (t) => <LintCell t={t} /> },
    {
      key: 'lastUsed', header: he.tmpl.columns.lastUsed,
      cell: (t) => (t.lastUsedAt ? <span className="num">{formatDate(t.lastUsedAt)}</span> : <span className="muted">—</span>),
    },
  ];

  const templates = list.data?.templates ?? [];
  return (
    <>
      <ScreenHeader
        title={he.broadcasts.title}
        actions={(
          <>
            <Link to="/broadcasts/templates/new?designs=1" className="btn btn--secondary btn--md">{heD.gallery.fromTemplates}</Link>
            <Link to="/broadcasts/templates/new" className="btn btn--primary btn--md">{he.tmpl.newTemplate}</Link>
          </>
        )}
      />
      <BroadcastsSubnav />
      <p className="footnote">{he.tmpl.mentalModel}</p>
      {list.data && list.data.senderIdentificationConfigured === false ? (
        <InfoStrip tone="warn">
          <p><strong>{he.tmpl.senderMissingTitle}</strong></p>
          <p>{he.tmpl.senderMissingBody}</p>
          <p><ScreenLink to="/settings/business" className="btn btn--secondary btn--sm">{he.tmpl.senderMissingLink}</ScreenLink></p>
        </InfoStrip>
      ) : null}

      {error ? <InfoStrip tone="warn"><p role="alert">{error}</p></InfoStrip> : null}
      {list.loading && !list.data ? <Loading label={he.shell.loading} /> : null}
      {list.error ? <ErrorState title={he.errors.loadFailed} onRetry={list.refetch} retryLabel={he.errors.retry} /> : null}

      {list.data && templates.length === 0 ? (
        <EmptyState
          title={he.tmpl.emptyTitle}
          action={(
            <>
              <Link to="/broadcasts/new" className="btn btn--secondary btn--md">{he.tmpl.writeBroadcast}</Link>
              <Link to="/broadcasts/templates/new" className="btn btn--primary btn--md">{he.tmpl.newTemplate}</Link>
            </>
          )}
        />
      ) : null}

      {templates.length > 0 ? (
        <DataTable
          caption={he.tmpl.title} columns={columns} rows={templates} rowKey={(t) => t.id}
          actions={(t) => (
            <div className="row-actions">
              {t.assistantDraft
                ? <Button variant="secondary" size="sm" disabled disabledReason={he.tmpl.notSaved}>{he.tmpl.use}</Button>
                : <Button variant="secondary" size="sm" loading={busyId === t.id} onClick={() => void use(t)}>{he.tmpl.use}</Button>}
              {t.design ? <Button variant="quiet" size="sm" onClick={() => setViewing(t)}>{heD.templates.view}</Button> : null}
              <Link to={`/broadcasts/templates/${t.id}`} className="btn btn--quiet btn--sm">{he.tmpl.edit}</Link>
              <TestSendButton source="template" sourceId={t.id} size="sm" label={he.tmpl.test} />
              <OwnerOnly><Button variant="quiet" size="sm" onClick={() => setDeleting(t)}>{he.tmpl.delete}</Button></OwnerOnly>
            </div>
          )}
        />
      ) : null}

      {list.data ? (
        <div className="head-actions">
          <OwnerOnly><TestSendButton source="neutral" label={he.tmpl.neutralTest} />
          <span className="footnote">{he.tmpl.neutralTestNote}</span></OwnerOnly>
        </div>
      ) : null}

      <Modal
        open={viewing !== null} title={heD.templates.viewTitle(viewing?.name ?? '')} width={640} onClose={closeViewing}
        footer={<Button variant="secondary" onClick={closeViewing}>{heD.editor.close}</Button>}
      >
        {viewing ? (
          <div className="review-preview">
            <DesignFrame src={`/api/templates/${viewing.id}/preview?v=${viewing.contentVersion}`} width={600} height={estimateHeight(viewing.design, 600)} title={heD.preview.frame} />
          </div>
        ) : null}
      </Modal>

      <Modal
        open={deleting !== null} title={he.tmpl.deleteTitle} onClose={() => setDeleting(null)}
        footer={(
          <>
            <Button variant="secondary" onClick={() => setDeleting(null)}>{he.tmpl.cancel}</Button>
            <Button variant="destructive" loading={busyId !== null && busyId === deleting?.id} onClick={() => void remove()}>{he.tmpl.delete}</Button>
          </>
        )}
      >
        <p>{he.interpolate(he.tmpl.deleteConfirm, { name: deleting?.name ?? '' }).join('')}</p>
      </Modal>
    </>
  );
}
