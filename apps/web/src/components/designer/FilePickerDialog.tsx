/** Choose an uploaded file, for a block in a designed message or a text block in a plain one. */
import { ScreenLink } from '../refused.tsx';
import { Button, EmptyState, Loading, Modal } from '../primitives.tsx';
import { UserText } from '../../lib/bidi.tsx';
import { main as he } from '../../i18n/index.ts';
import { formatBytes } from '../../lib/format.ts';
import { useQuery } from '../../lib/hooks.tsx';
import { WaitingChip } from '../fileApproval.tsx';
import type { FileSummary } from '../../lib/api.ts';

function List({ onPick }: { onPick: (fileId: string) => void }) {
  const files = useQuery<{ files: FileSummary[] }>('/api/files');
  if (files.loading && !files.data) return <Loading label={he.shell.loading} />;
  if (files.data && files.data.files.length === 0) {
    return <EmptyState title={he.empty.files.title} body={he.empty.files.body} action={<ScreenLink to="/files" className="btn btn--secondary btn--sm">{he.files.title}</ScreenLink>} />;
  }
  return (
    <ul className="file-picker">
      {(files.data?.files ?? []).map((f) => (
        <li key={f.id} className="file-picker__item">
          <span className="file-picker__name"><UserText value={f.name} /></span>
          <span className="file-picker__size num">{formatBytes(f.sizeBytes)}</span>
          {/* It has no address to print in the message yet. An owner approves it on its own screen. */}
          {f.waiting ? <ScreenLink to={`/files/${f.id}`} instead={<WaitingChip />}><WaitingChip /></ScreenLink> : <Button variant="secondary" size="sm" onClick={() => onPick(f.id)}>{he.composer.insertFilePick}</Button>}
        </li>
      ))}
    </ul>
  );
}

export function FilePickerDialog({ open, onClose, onPick }: { open: boolean; onClose: () => void; onPick: (fileId: string) => void }) {
  return (
    <Modal open={open} title={he.composer.insertFileTitle} onClose={onClose} footer={<Button variant="secondary" onClick={onClose}>{he.composer.insertFileClose}</Button>}>
      <List onPick={onPick} />
    </Modal>
  );
}
