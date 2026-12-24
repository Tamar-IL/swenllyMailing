/**
 * apps/web/src/components/assistantCards.tsx — the `מהמערכת` cards (doc 21 §5.2, visual 23 §5).
 *
 * Every card is a thin VIEW on app state with real buttons. None of them calls the assistant
 * endpoint, so with `/api/assistant/*` answering 503 every button here still works (doc 21 §4.5; a
 * test pins it). The import review TABLE is never here: the card shows counts and a link to the
 * full-screen review (§7.3), and the model never sees any of it.
 *
 * Card kinds are the seven of the frozen `show_card` list plus the `step_link` variant of the hand-off
 * card H (the app's own turn for the template and test-email rows; not a model-visible kind).
 */
import { FileName } from '../lib/bidi.tsx';
import { useState, type ReactNode } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { Button } from './primitives.tsx';
import { Tabs } from './data.tsx';
import { UploadPanel, PasteForm } from './import.tsx';
import { ManualAddDialog } from './manualAdd.tsx';
import { IconArrow, IconRows } from './icons.tsx';
import { ManualSetupButton } from './setup.tsx';
import { api, ApiError, type GroupView, type ImportBatch, type ImportConfig } from '../lib/api.ts';
import { importedCount, isPasted, notImportedCount, ttlLabel } from '../lib/importFlow.ts';
import { useImportIntake } from '../lib/useImportIntake.ts';
import { useQuery, useToast } from '../lib/hooks.tsx';
import { formatNumber } from '../lib/format.ts';
import { assistantWords } from '../i18n/index.ts';
const a = assistantWords.a;
import { main as he } from '../i18n/index.ts';
import { setupWords as hs } from '../i18n/index.ts';
import type { SetupStep } from '../lib/setup.tsx';
import type { LogItem } from '../lib/assistantLog.ts';
import { useId } from 'react';

/** Shell of every card: bordered, labelled `מהמערכת` in real text, one accent bar (visual 23 §5.1). */
export function SysCard({ title, tags, children, actions, headingRef }: {
  title: ReactNode; tags?: ReactNode; children?: ReactNode; actions?: ReactNode; headingRef?: React.Ref<HTMLHeadingElement>;
}) {
  const id = useId();
  return (
    <section className="sys-card" role="group" aria-labelledby={id} tabIndex={-1}>
      <div className="sys-card__head">
        <span className="sys-card__source"><IconRows size={14} /><span>{a.card.source}</span></span>
        {tags ? <span className="sys-card__tags">{tags}</span> : null}
      </div>
      <div className="sys-card__body">
        <h3 className="sys-card__title" id={id} tabIndex={-1} ref={headingRef}>{title}</h3>
        {children}
        {actions ? <div className="sys-card__actions">{actions}</div> : null}
      </div>
    </section>
  );
}

const Chip = ({ children }: { children: ReactNode }) => <span className="chip-neutral">{children}</span>;

// ---------------------------------------------------------------------------------------------
// A. הוספת נרשמים
// ---------------------------------------------------------------------------------------------

export function AddRecipientsCard({ initialTab = 'file' }: { initialTab?: 'file' | 'paste' | 'single' }) {
  const navigate = useNavigate();
  const config = useQuery<ImportConfig>('/api/imports/config');
  const intake = useImportIntake(config.data, (id) => navigate(`/subscribers/import/${id}`));
  const [tab, setTab] = useState<'file' | 'paste' | 'single'>(initialTab);
  const [pasteText, setPasteText] = useState('');
  const [singleOpen, setSingleOpen] = useState(false);
  const toast = useToast();

  return (
    <SysCard title={a.card.addTitle}>
      <Tabs<'file' | 'paste' | 'single'>
        ariaLabel={a.card.tabs.label} active={tab} onSelect={setTab}
        items={[
          { key: 'file', label: a.card.tabs.file }, { key: 'paste', label: a.card.tabs.paste }, { key: 'single', label: a.card.tabs.single },
        ]}
      />
      {config.loading && !config.data ? <p className="sys-card__meta">{a.card.loading}</p> : null}
      {!config.data && !config.loading ? (
        <p className="sys-card__meta">{a.card.loadFailed} <Button variant="text" onClick={config.refetch}>{a.card.retry}</Button></p>
      ) : null}
      {config.data && tab === 'file' ? (
        <>
          <UploadPanel
            config={config.data} phase={intake.phase} errorText={intake.errorText}
            onFile={(f) => void intake.onFile(f)} onRetry={intake.retry}
          />
          <p className="sys-card__meta">{a.card.uploadSecurity}</p>
        </>
      ) : null}
      {config.data && tab === 'paste' ? (
        <>
          <PasteForm text={pasteText} setText={setPasteText} busy={intake.phase === 'uploading'} onPaste={(t) => void intake.onPaste(t)} error={intake.errorText} />
          <p className="sys-card__meta">{a.card.pasteToImportOnly}</p>
        </>
      ) : null}
      {tab === 'single' ? (
        <>
          <p>{a.card.singleBody}</p>
          <div><Button variant="primary" onClick={() => setSingleOpen(true)}>{a.card.singleButton}</Button></div>
          <ManualAddDialog
            open={singleOpen} onClose={() => setSingleOpen(false)} config={config.data}
            onAdded={() => { setSingleOpen(false); toast(he.shell.copied); }}
          />
        </>
      ) : null}
    </SysCard>
  );
}

// ---------------------------------------------------------------------------------------------
// C/D/J. Import review (compact)
// ---------------------------------------------------------------------------------------------

export function ImportReviewCard({ id }: { id: string }) {
  const q = useQuery<ImportBatch>(`/api/imports/${id}`);
  const cfg = useQuery<ImportConfig>('/api/imports/config');
  const navigate = useNavigate();
  const [gone, setGone] = useState(false);
  const [error, setError] = useState<string | null>(null);

  if (q.loading && !q.data) return <SysCard title={a.card.reviewTitle}><p className="sys-card__meta">{a.card.loading}</p></SysCard>;
  if (q.error?.status === 404 || gone) return <StaleCard />;
  if (!q.data) {
    return (
      <SysCard title={a.card.reviewTitle} actions={<Button variant="secondary" onClick={q.refetch}>{a.card.retry}</Button>}>
        <p>{a.card.loadFailed}</p>
      </SysCard>
    );
  }
  const b = q.data;
  const pasted = isPasted(b.source);
  if (b.status === 'expired' || b.status === 'cancelled' || b.status === 'failed') return <StaleCard />;

  if (b.status === 'committing' || b.status === 'committed' || b.status === 'halted') {
    return (
      <SysCard title={a.card.doneTitle} actions={<Link to="/subscribers" className="btn btn--secondary btn--md">{a.card.toSubscribers}</Link>}>
        <p>{formatNumber(b.progress.invitesScheduled)} / {formatNumber(b.rowCount)}</p>
      </SysCard>
    );
  }

  const hoursLeft = Math.max(1, Math.round((new Date(b.stagedExpiresAt).getTime() - Date.now()) / 3_600_000));
  const ttl = ttlLabel(cfg.data?.stagedTtlHours && hoursLeft > cfg.data.stagedTtlHours ? cfg.data.stagedTtlHours : hoursLeft);
  const remove = async () => {
    setError(null);
    try { await api(`/api/imports/${id}`, { method: 'DELETE' }); setGone(true); } catch (e) {
      if (e instanceof ApiError && e.status === 404) setGone(true); else setError(a.card.deleteFailed);
    }
  };
  return (
    <SysCard
      title={pasted ? a.card.pasteTitle : a.card.reviewTitle}
      actions={(
        <>
          <Button variant="primary" onClick={() => navigate(`/subscribers/import/${id}`)}>{pasted ? a.card.reviewPaste : a.card.review}</Button>
          <Button variant="destructive" className="btn--end" onClick={() => void remove()}>{pasted ? a.card.deletePaste : a.card.deleteFile}</Button>
        </>
      )}
    >
      {b.filename && !pasted ? <p className="sys-card__meta"><FileName name={b.filename} className="fname" /></p> : null}
      <p>{a.card.reviewOf.replace('{n}', formatNumber(b.rowCount))}</p>
      <div className="sys-stats">
        <div><span className="sys-stat__n">{formatNumber(importedCount(b.counts))}</span><span className="sys-stat__l">{a.card.imported}</span></div>
        <div><span className="sys-stat__n">{formatNumber(notImportedCount(b))}</span><span className="sys-stat__l">{a.card.notImported}</span></div>
      </div>
      <p className="sys-card__meta">{a.card.expiry.replace('{ttl}', ttl)}</p>
      {error ? <p className="sys-card__meta" role="status">{error}</p> : null}
    </SysCard>
  );
}

function StaleCard() {
  return (
    <section className="sys-card sys-card--stale" role="group" aria-label={a.card.source} tabIndex={-1}>
      <div className="sys-card__head"><span className="sys-card__source"><IconRows size={14} /><span>{a.card.source}</span></span></div>
      <div className="sys-card__body"><p>{a.card.stale}</p></div>
    </section>
  );
}

// ---------------------------------------------------------------------------------------------
// E. Group
// ---------------------------------------------------------------------------------------------

export function GroupCard({ id }: { id: string | null }) {
  if (id === null) {
    return (
      <SysCard title={a.card.groupsTitle} actions={<Link to="/subscribers/groups" className="btn btn--primary btn--md">{a.card.groupsOpen}</Link>}>
        <p>{a.card.groupsBody}</p>
      </SysCard>
    );
  }
  return <GroupById id={id} />;
}

function GroupById({ id }: { id: string }) {
  const q = useQuery<{ group: GroupView }>(`/api/groups/${id}`);
  if (q.loading && !q.data) return <SysCard title={a.card.groupTitle}><p className="sys-card__meta">{a.card.loading}</p></SysCard>;
  if (q.error?.status === 404) return <StaleCard />;
  if (!q.data) {
    return (
      <SysCard title={a.card.groupTitle} actions={<Button variant="secondary" onClick={q.refetch}>{a.card.retry}</Button>}>
        <p>{a.card.loadFailed}</p>
      </SysCard>
    );
  }
  const g = q.data.group;
  return (
    <SysCard
      // The owner's group name is isolated (bdi): concatenated next to the Hebrew prefix a Latin name would reorder the colon.
      title={<>{a.card.groupTitle}: <bdi dir="auto">{g.name}</bdi></>}
      tags={g.createdByAssistant ? <Chip>{a.card.assistantChip}</Chip> : null}
      actions={<Link to={`/subscribers/groups/${id}`} className="btn btn--secondary btn--md">{a.card.open}</Link>}
    >
      <p>{a.card.counts.replace('{m}', formatNumber(g.members)).replace('{a}', formatNumber(g.active)).replace('{p}', formatNumber(g.pending))}</p>
      <p className="sys-card__meta"><strong>{a.card.joinLabel}</strong> {a.card.joinValue}</p>
      {!g.ownerSaved ? <p className="sys-card__meta">{a.card.unsaved}</p> : null}
    </SysCard>
  );
}

// ---------------------------------------------------------------------------------------------
// H. Hand-off
// ---------------------------------------------------------------------------------------------

function HandOff({ title, body, to, label, primary = true }: { title: string; body: string; to: string; label: string; primary?: boolean }) {
  return (
    <SysCard
      title={title}
      actions={(
        <Link to={to} className={`btn ${primary ? 'btn--primary btn--lg' : 'btn--secondary btn--md'}`}>
          <span className="btn__label">{label}</span><IconArrow size={16} className="icon-mirror" />
        </Link>
      )}
    >
      <p className="sys-card__body-text">{body}</p>
    </SysCard>
  );
}

export function StepLinkCard({ step }: { step: SetupStep }) {
  return (
    <HandOff
      title={hs.stepName[step]} body={a.start.stepTurn[step]} to={hs.stepPath[step]} label={a.card.open} primary={false}
    />
  );
}

export function ManualSetupCard() {
  return (
    <SysCard title={a.card.manualSetup.title} actions={<ManualSetupButton />}>
      <p className="sys-card__body-text">{a.card.manualSetup.body}</p>
    </SysCard>
  );
}

// ---------------------------------------------------------------------------------------------
// G. "הכנתי" — what the assistant prepared, read from the stored notice (no Undo: no endpoint yet)
// ---------------------------------------------------------------------------------------------

const EFFECT_WHAT: Record<string, string> = {
  draft_created: a.card.effectDraft, draft_updated: a.card.effectDraft,
  template_created: a.card.effectTemplate, template_updated: a.card.effectTemplate,
  group_created: a.card.effectGroup, import_staged: a.card.effectImport, test_queued: a.card.effectTest,
};
const effectHref = (effect: string, ref: string | null): string | null => {
  switch (effect) {
    case 'draft_created': case 'draft_updated': return ref ? `/broadcasts/new?draft=${ref}` : '/broadcasts';
    case 'template_created': case 'template_updated': return ref ? `/broadcasts/templates/${ref}` : '/broadcasts/templates';
    case 'group_created': return ref ? `/subscribers/groups/${ref}` : '/subscribers/groups';
    case 'import_staged': return ref ? `/subscribers/import/${ref}` : null;
    case 'test_queued': return '/setup/test-email';
    default: return null;
  }
};

export function PreparedCard({ effects }: { effects: { effect: string; ref_id: string | null }[] }) {
  const known = effects.filter((e) => EFFECT_WHAT[e.effect]);
  if (known.length === 0) return null;
  const kinds = known.map((e) => EFFECT_WHAT[e.effect]!).join(a.outcome.kindSeparator);
  return (
    <SysCard title={a.card.prepared.replace('{kinds}', kinds)} tags={<Chip>{a.card.doneByAssistant}</Chip>}>
      <ul className="sys-list">
        {known.map((e, i) => {
          const href = effectHref(e.effect, e.ref_id);
          return (
            <li key={`${e.effect}${e.ref_id ?? ''}${i}`}>
              <span>{EFFECT_WHAT[e.effect]}</span>
              {href ? (
                <Link to={href} className="btn btn--secondary btn--sm" aria-label={a.card.openAria.replace('{what}', EFFECT_WHAT[e.effect]!)}>{a.card.open}</Link>
              ) : null}
            </li>
          );
        })}
      </ul>
      <p className="sys-card__meta">{a.card.noUndo}</p>
    </SysCard>
  );
}

// ---------------------------------------------------------------------------------------------
// The dispatcher
// ---------------------------------------------------------------------------------------------

export function CardFor({ item }: { item: Extract<LogItem, { type: 'card' | 'notice' }> }) {
  if (item.type === 'notice') return <PreparedCard effects={item.effects} />;
  switch (item.kind) {
    case 'import_upload': return <AddRecipientsCard initialTab={item.step === 'paste' ? 'paste' : 'file'} />;
    case 'import_review': return item.refId ? <ImportReviewCard id={item.refId} /> : null;
    case 'group_assign': return <GroupCard id={item.refId} />;
    case 'composer':
      return (
        <HandOff
          title={a.card.handoffSend.title} body={a.card.handoffSend.body} label={a.card.handoffSend.button}
          to={item.refId ? `/broadcasts/new?draft=${item.refId}` : '/broadcasts/new'}
        />
      );
    case 'handoff_settings':
      return <HandOff title={a.card.handoffSettings.title} body={a.card.handoffSettings.body} label={a.card.handoffSettings.button} to="/settings" />;
    case 'handoff_subscribers':
      return <HandOff title={a.card.handoffSubscribers.title} body={a.card.handoffSubscribers.body} label={a.card.handoffSubscribers.button} to="/subscribers" primary={false} />;
    case 'manual_setup': return <ManualSetupCard />;
    case 'step_link': return item.step ? <StepLinkCard step={item.step as SetupStep} /> : null;
    default: return null;
  }
}
