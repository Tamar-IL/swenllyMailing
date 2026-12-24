/** An editor's file waits for an owner. What each of them sees about it, and the owner's one action. */
import { useState } from 'react';
import { Button, Modal } from './primitives.tsx';
import { InfoStrip } from './status.tsx';
import { UserText } from '../lib/bidi.tsx';
import { account as accountWords_ } from '../i18n/index.ts';
const { fileWaiting: w } = accountWords_;
import { api, type FileSummary } from '../lib/api.ts';
import { useIsOwner, useToast } from '../lib/hooks.tsx';

export const WaitingChip = () => <span className="chip-neutral chip-neutral--warn">{w.chip}</span>;

/** The owner reads a file before saying yes to it. It is saved, never opened inside the site. */
export function DownloadFile({ file }: { file: Pick<FileSummary, 'id' | 'name'> }) {
  if (!useIsOwner()) return null;
  return <a className="btn btn--text btn--sm" href={`/api/files/${file.id}/download`} download aria-label={`${w.download}: ${file.name}`}>{w.download}</a>;
}

export function ApproveFile({ file, onChanged, size = 'sm' }: { file: Pick<FileSummary, 'id' | 'name' | 'waiting'>; onChanged: () => void; size?: 'sm' | 'md' }) {
  const toast = useToast();
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState(false);
  if (!useIsOwner() || !file.waiting) return null;
  const approve = async () => {
    setBusy(true); setFailed(false);
    try { await api(`/api/files/${file.id}/approve`, { method: 'POST', body: {} }); toast(w.approved); setOpen(false); onChanged(); }
    catch { setFailed(true); } finally { setBusy(false); }
  };
  return (
    <>
      <Button variant="secondary" size={size} aria-label={`${w.approve}: ${file.name}`} onClick={() => { setFailed(false); setOpen(true); }}>{w.approve}</Button>
      <Modal open={open} title={w.approveTitle} onClose={() => setOpen(false)} footer={(
        <>
          <Button variant="secondary" onClick={() => setOpen(false)}>{w.cancel}</Button>
          <Button variant="primary" loading={busy} onClick={() => void approve()}>{w.approve}</Button>
        </>
      )}>
        <p><strong><UserText value={file.name} /></strong></p>
        <p>{w.approveBody}</p>
        <p><DownloadFile file={file} /></p>
        {failed ? <p className="field__error" role="alert">{w.failed}</p> : null}
      </Modal>
    </>
  );
}

export function FileWaits({ file, onChanged }: { file: FileSummary; onChanged: () => void }) {
  const owner = useIsOwner();
  if (!file.waiting) return null;
  return (
    <InfoStrip tone="warn">
      <p>{owner ? w.owner(file.waiting.addedBy) : w.editor}</p>
      <div className="strip-actions"><DownloadFile file={file} /><ApproveFile file={file} onChanged={onChanged} /></div>
    </InfoStrip>
  );
}
