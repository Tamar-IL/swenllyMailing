/** Search, rename, and taking a file off the list. Nothing here can break a link that was already sent, and the words say so. */
import { useState } from 'react';
import { Button, Modal, TextField } from './primitives.tsx';
import { Toggle } from './designer/PreviewPane.tsx';
import { pictures } from '../i18n/index.ts';
const hf = pictures.files;
import { api, ApiError, type FileSummary } from '../lib/api.ts';
import { useIsOwner, useToast } from '../lib/hooks.tsx';

export function FileListTools({ typed, onTyped, hidden, onHidden }: { typed: string; onTyped: (v: string) => void; hidden: boolean; onHidden: (v: boolean) => void }) {
  return (
    <>
      <div className="picture-search">
        <TextField label={hf.search} type="search" value={typed} onChange={(e) => onTyped(e.currentTarget.value)} />
        <Toggle label={hf.which} value={hidden ? 'hidden' : 'listed'} options={[['listed', hf.listed], ['hidden', hf.hidden]]} onChange={(v) => onHidden(v === 'hidden')} />
      </div>
      {hidden ? <p className="footnote">{hf.hiddenNote}</p> : null}
    </>
  );
}

const split = (name: string): [string, string] => { const ext = /\.[A-Za-z0-9]{1,8}$/.exec(name)?.[0] ?? ''; return [name.slice(0, name.length - ext.length), ext]; };

export function FileRowActions({ file, onChanged }: { file: FileSummary; onChanged: () => void }) {
  const toast = useToast();
  const [dialog, setDialog] = useState<'rename' | 'remove' | null>(null);
  const [name, setName] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const change = async (body: { name?: string; hidden?: boolean }, done: string) => {
    setBusy(true); setError(null);
    try { await api(`/api/files/${file.id}`, { method: 'PATCH', body }); toast(done); setDialog(null); onChanged(); }
    catch (err) {
      const words = err instanceof ApiError && err.code === 'file_name_required' ? hf.renameRequired : err instanceof ApiError && err.code === 'file_name_in_use' ? hf.renameInUse : hf.failed;
      if (dialog) setError(words); else toast(words);
    } finally { setBusy(false); }
  };
  if (!useIsOwner()) return null;
  const open = (which: 'rename' | 'remove') => { setError(null); setName(split(file.name)[0]); setDialog(which); };
  const rename = () => (name.trim() === '' ? setError(hf.renameRequired) : void change({ name }, hf.renamed));
  return (
    <div className="row-actions">
      <Button variant="quiet" size="sm" aria-label={`${hf.rename}: ${file.name}`} onClick={() => open('rename')}>{hf.rename}</Button>
      {file.hidden
        ? <Button variant="quiet" size="sm" loading={busy} aria-label={`${hf.restore}: ${file.name}`} onClick={() => void change({ hidden: false }, hf.restored)}>{hf.restore}</Button>
        : <Button variant="quiet" size="sm" aria-label={`${hf.remove}: ${file.name}`} onClick={() => open('remove')}>{hf.remove}</Button>}
      <Modal open={dialog === 'rename'} title={hf.renameTitle} onClose={() => setDialog(null)} footer={(
        <>
          <Button variant="secondary" onClick={() => setDialog(null)}>{hf.cancel}</Button>
          <Button variant="primary" loading={busy} onClick={rename}>{hf.save}</Button>
        </>
      )}>
        <form onSubmit={(e) => { e.preventDefault(); rename(); }}>
          <TextField label={hf.renameLabel} help={hf.renameHelp} value={name} maxLength={180} error={error} onChange={(e) => setName(e.currentTarget.value)} data-autofocus />
        </form>
      </Modal>
      <Modal open={dialog === 'remove'} title={hf.removeTitle} onClose={() => setDialog(null)} footer={(
        <>
          <Button variant="secondary" onClick={() => setDialog(null)}>{hf.cancel}</Button>
          <Button variant="destructive" loading={busy} onClick={() => void change({ hidden: true }, hf.removed)}>{hf.removeConfirm}</Button>
        </>
      )}>
        <p><strong dir="auto">{file.name}</strong></p>
        <p>{hf.removeBody}</p>
        <p>{hf.removeLinks}</p>
        <p className="footnote">{hf.removeSpace}</p>
        {error ? <p className="field__error" role="alert">{error}</p> : null}
      </Modal>
    </div>
  );
}
