/** Adding pictures: by button, by dropping them, or by pasting. One place, so every screen accepts the same things. */
import { useEffect, useRef, useState, type DragEvent, type ReactNode } from 'react';
import { Button } from '../primitives.tsx';
import { IconUpload } from '../icons.tsx';
import { pictures as hp } from '../../i18n/index.ts';
import type { PictureView } from '../../lib/api.ts';
import { addPicture, picturesIn, problemCode } from '../../lib/pictures.ts';

export const problemWords = (code: string): string => hp.problems[code] ?? hp.problems['other']!;

export type Adding = { busy: { n: number; total: number } | null; error: string | null; add: (files: File[]) => Promise<void> };
/** Sends one after another: a slow line gets a true count, and a refused one does not stop the rest. */
export function useAddPictures(onAdded: (added: PictureView[]) => void): Adding {
  const [busy, setBusy] = useState<Adding['busy']>(null);
  const [error, setError] = useState<string | null>(null);
  const running = useRef(false);
  const add = async (files: File[]): Promise<void> => {
    if (files.length === 0 || running.current) return;
    running.current = true; setError(null);
    const added: PictureView[] = [];
    try {
      for (const [i, file] of files.entries()) {
        setBusy({ n: i + 1, total: files.length });
        try { added.push(await addPicture(file)); } catch (err) { setError(problemWords(problemCode(err))); }
      }
    } finally { running.current = false; setBusy(null); }
    if (added.length > 0) onAdded(added);
  };
  return { busy, error, add };
}

/** Handlers for anything a picture can be dropped on. */
export function useDrop(onFiles: (files: File[]) => void) {
  const [over, setOver] = useState(false);
  return {
    over,
    handlers: {
      onDragOver: (e: DragEvent) => { e.preventDefault(); setOver(true); },
      onDragLeave: () => setOver(false),
      onDrop: (e: DragEvent) => { e.preventDefault(); setOver(false); onFiles(picturesIn(e.dataTransfer)); },
    },
  };
}

export function PickButton({ children, onFiles, multiple = false, variant = 'secondary', size = 'md', loading = false }: {
  children: ReactNode; onFiles: (files: File[]) => void; multiple?: boolean; variant?: 'primary' | 'secondary' | 'quiet'; size?: 'sm' | 'md'; loading?: boolean;
}) {
  const input = useRef<HTMLInputElement>(null);
  return (
    <>
      <Button variant={variant} size={size} loading={loading} onClick={() => input.current?.click()}>{children}</Button>
      <input
        ref={input} type="file" accept="image/*" multiple={multiple} hidden data-picture-input aria-label={hp.library.pick}
        onChange={(e) => { const files = [...(e.currentTarget.files ?? [])]; e.currentTarget.value = ''; onFiles(files); }}
      />
    </>
  );
}

export function PictureAdder({ adding, multiple = false }: { adding: Adding; multiple?: boolean }) {
  const { busy, error, add } = adding;
  const drop = useDrop((files) => void add(multiple ? files : files.slice(0, 1)));
  // Paste works anywhere on the screen except inside a field, where it means text.
  const latest = useRef(add);
  useEffect(() => { latest.current = add; });
  useEffect(() => {
    const onPaste = (e: ClipboardEvent) => {
      const files = picturesIn(e.clipboardData);
      if (files.length === 0) return;
      e.preventDefault(); void latest.current(files);
    };
    document.addEventListener('paste', onPaste);
    return () => document.removeEventListener('paste', onPaste);
  }, []);
  return (
    <div className="picture-adder">
      <div className={`dropzone picture-adder__zone${drop.over ? ' is-active' : ''}`} {...drop.handlers}>
        <IconUpload size={24} />
        <p className="picture-adder__line"><span className="picture-adder__hint">{hp.library.dropHint}</span> <PickButton onFiles={(f) => void add(f)} multiple={multiple} loading={busy !== null}>{hp.library.pick}</PickButton></p>
        <p className="footnote">{hp.library.dropNote}</p>
      </div>
      <p className="picture-adder__status" role="status">{busy ? hp.library.uploading(busy.n, busy.total) : ''}</p>
      {error ? <p className="field__error" role="alert">{error}</p> : null}
    </div>
  );
}
