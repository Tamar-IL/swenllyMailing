/** Choose a picture for a message or for the logo: add a new one, or take one from the library. */
import { Button, ErrorState, Loading, Modal, TextField } from '../primitives.tsx';
import { InfoStrip } from '../status.tsx';
import { PictureAdder, useAddPictures } from './PictureAdder.tsx';
import { usePictures } from './usePictures.ts';
import { main as he } from '../../i18n/index.ts';
import { pictures as hp } from '../../i18n/index.ts';
import type { PictureView } from '../../lib/api.ts';
import { imageUrl } from '../../lib/pictures.ts';

function Contents({ onPick }: { onPick: (p: PictureView) => void }) {
  const lib = usePictures();
  const adding = useAddPictures((added) => onPick(added[0]!));
  return (
    <div className="picture-picker">
      <PictureAdder adding={adding} />
      {lib.limits && !lib.limits.sendable ? <InfoStrip tone="warn"><p>{hp.library.notSendable}</p></InfoStrip> : null}
      {lib.loading && !lib.loaded ? <Loading label={he.shell.loading} /> : null}
      {lib.error ? <ErrorState title={he.errors.loadFailed} onRetry={lib.refetch} retryLabel={he.errors.retry} /> : null}
      {lib.total > 6 || lib.q !== '' ? <TextField label={hp.library.search} type="search" value={lib.typed} onChange={(e) => lib.setTyped(e.currentTarget.value)} /> : null}
      {lib.loaded && lib.pictures.length === 0 && lib.q !== '' ? <p className="muted">{hp.library.noMatch}</p> : null}
      <ul className="picture-grid picture-grid--pick">
        {lib.pictures.map((p) => (
          <li key={p.id}>
            <button type="button" className="picture-tile" aria-label={hp.picker.choose(p.name)} onClick={() => onPick(p)}>
              <span className="picture-tile__shot"><img src={imageUrl(p.id)} alt="" loading="lazy" /></span>
              <span className="picture-tile__name"><bdi>{p.name}</bdi></span>
            </button>
          </li>
        ))}
      </ul>
      {lib.hasMore ? <Button variant="quiet" size="sm" loading={lib.loadingMore} onClick={() => void lib.loadMore()}>{hp.library.more}</Button> : null}
      {lib.moreFailed ? <p role="alert" className="field__error">{he.errors.loadFailed}</p> : null}
    </div>
  );
}

export function PictureDialog({ open, title = hp.picker.title, onClose, onPick }: { open: boolean; title?: string; onClose: () => void; onPick: (p: PictureView) => void }) {
  return (
    <Modal open={open} title={title} width={640} onClose={onClose} footer={<Button variant="secondary" onClick={onClose}>{hp.picker.close}</Button>}>
      <Contents onPick={onPick} />
    </Modal>
  );
}
