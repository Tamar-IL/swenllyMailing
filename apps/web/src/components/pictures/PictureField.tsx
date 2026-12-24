/** The place for a picture inside a block's form, and for the logo in the look of a message. */
import { useRef, useState } from 'react';
import { TextArea } from '../primitives.tsx';
import { BlockIcon } from '../designer/icons.tsx';
import { useAddPictures, useDrop } from './PictureAdder.tsx';
import { PictureDialog } from './PictureDialog.tsx';
import { pictures as hp } from '../../i18n/index.ts';
import { api, type PictureFacts, type PictureRef, type PictureView } from '../../lib/api.ts';
import { imageUrl, toFacts } from '../../lib/pictures.ts';

/** An empty place that takes a picture by click or by drop, or the picture that is there with "change" and "remove". */
export function PictureSlot({ picture, alt, label, onPick, onRemove, dialogTitle, optional = false }: {
  picture: PictureFacts | null; alt: string; label: string; onPick: (p: PictureView) => void; onRemove: () => void; dialogTitle?: string; optional?: boolean;
}) {
  const [open, setOpen] = useState(false);
  const adding = useAddPictures((added) => onPick(added[0]!));
  const drop = useDrop((files) => void adding.add(files.slice(0, 1)));
  const box = useRef<HTMLDivElement>(null);
  return (
    <div ref={box} className={`picture-slot${drop.over ? ' is-over' : ''}`} role="group" aria-label={label} {...drop.handlers}>
      {picture ? (
        <>
          <span className="picture-slot__shot"><img src={imageUrl(picture.pictureId)} alt={alt} /></span>
          <span className="picture-slot__actions">
            <button type="button" className="btn btn--secondary btn--sm" onClick={() => setOpen(true)}>{hp.field.change}</button>
            <button
              type="button" className="btn btn--quiet btn--sm"
              onClick={() => { onRemove(); requestAnimationFrame(() => box.current?.querySelector<HTMLElement>('button')?.focus()); }}
            >{hp.field.remove}</button>
          </span>
        </>
      ) : (
        <button type="button" className="picture-slot__add" disabled={adding.busy !== null} onClick={() => setOpen(true)}>
          <BlockIcon type="picture" size={26} />
          <span><strong>{adding.busy ? hp.library.uploading(1, 1) : label}</strong>{optional ? <span className="muted"> ({hp.field.optional})</span> : null}</span>
          <span className="footnote picture-slot__hint">{hp.field.addHint}</span>
        </button>
      )}
      {adding.error ? <p className="field__error" role="alert">{adding.error}</p> : null}
      <PictureDialog open={open} {...(dialogTitle ? { title: dialogTitle } : {})} onClose={() => setOpen(false)} onPick={(p) => { setOpen(false); onPick(p); }} />
    </div>
  );
}

export function PictureField({ picture, onChange, error, altError, onAltBlur, optional = false }: {
  picture: PictureRef | null; onChange: (next: PictureRef | null) => void; error: string | null; altError: string | null; onAltBlur: () => void; optional?: boolean;
}) {
  /** A picture that came without words: the first ones written here become its words in the library too. */
  const [wordless, setWordless] = useState<string | null>(null);
  const remember = () => {
    onAltBlur();
    if (!picture || wordless !== picture.pictureId || picture.alt.trim() === '') return;
    setWordless(null);
    void api(`/api/pictures/${picture.pictureId}`, { method: 'PATCH', body: { altText: picture.alt } }).catch(() => {});   // a convenience; the message has its own copy
  };
  return (
    <div className="picture-field">
      <PictureSlot
        picture={picture} alt={picture?.alt ?? ''} label={hp.field.add} optional={optional}
        onPick={(p) => { setWordless(p.altText === '' ? p.id : null); onChange({ ...toFacts(p), alt: p.altText }); }} onRemove={() => onChange(null)}
      />
      {error ? <p className="field__error" role="alert">{error}</p> : null}
      {picture ? (
        <TextArea
          label={hp.field.alt} help={hp.field.altHelp} rows={2} maxLength={200} value={picture.alt} error={altError} onBlur={remember}
          onChange={(e) => onChange({ ...picture, alt: e.currentTarget.value })}
        />
      ) : null}
    </div>
  );
}
