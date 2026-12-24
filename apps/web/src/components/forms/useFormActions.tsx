/** What can be done to a form, the same from its row and from its own page. */
import { useState, type ReactNode } from 'react';
import type { MenuItem } from '../campaigns/RowMenu.tsx';
import { DeleteFormDialog, RenameFormDialog } from './dialogs.tsx';
import { api } from '../../lib/api.ts';
import { formError, type FormAnswer, type FormSummary, type StatusChange } from '../../lib/forms.ts';
import { useToast } from '../../lib/hooks.tsx';
import { forms as t } from '../../i18n/index.ts';

export function useFormActions({ onChanged, onCopied, onRemoved }: { onChanged: () => void; onCopied: (id: string) => void; onRemoved: () => void }): { menuOf: (f: FormSummary) => MenuItem[]; change: (f: FormSummary, c: StatusChange) => Promise<void>; dialogs: ReactNode } {
  const toast = useToast();
  const [renaming, setRenaming] = useState<FormSummary | null>(null);
  const [removing, setRemoving] = useState<FormSummary | null>(null);
  const change = async (f: FormSummary, c: StatusChange) => {
    try { await api(`/api/forms/${f.id}/status`, { method: 'POST', body: { change: c } }); toast(t.done[c]); }
    catch (err) { toast(formError(err)); }
    onChanged();
  };
  const duplicate = async (f: FormSummary) => {
    try { const out = await api<FormAnswer>(`/api/forms/${f.id}/duplicate`, { method: 'POST', body: {} }); toast(t.done.duplicated(out.form.name)); onCopied(out.form.id); }
    catch (err) { toast(formError(err)); }
  };
  const menuOf = (f: FormSummary): MenuItem[] => [
    { key: 'rename', label: t.action.rename, onSelect: () => setRenaming(f) },
    { key: 'duplicate', label: t.action.duplicate, onSelect: () => void duplicate(f) },
    ...(f.status === 'active' ? [{ key: 'pause', label: t.action.pause, onSelect: () => void change(f, 'pause') }] : []),
    ...(f.status === 'paused' ? [{ key: 'resume', label: t.action.resume, onSelect: () => void change(f, 'resume') }] : []),
    f.status === 'archived'
      ? { key: 'restore', label: t.action.restore, onSelect: () => void change(f, 'restore') }
      : { key: 'archive', label: t.action.archive, onSelect: () => void change(f, 'archive') },
    { key: 'delete', label: t.action.remove, danger: true, onSelect: () => setRemoving(f) },
  ];
  const dialogs = (
    <>
      <RenameFormDialog form={renaming} onClose={() => setRenaming(null)} onDone={() => { setRenaming(null); toast(t.done.renamed); onChanged(); }} />
      <DeleteFormDialog form={removing} onClose={() => setRemoving(null)} onDone={() => { setRemoving(null); toast(t.done.removed); onRemoved(); }} />
    </>
  );
  return { menuOf, change, dialogs };
}
