/** apps/web/src/pages/Pictures.tsx — `/pictures`, the owner's picture library (docs/design/26). */
import { useState } from 'react';
import { Button, EmptyState, ErrorState, Loading, TextField } from '../components/primitives.tsx';
import { InfoStrip, ScreenHeader } from '../components/status.tsx';
import { FilesSubnav } from '../components/subnav.tsx';
import { PictureAdder, useAddPictures } from '../components/pictures/PictureAdder.tsx';
import { PictureDetails } from '../components/pictures/PictureDetails.tsx';
import { usePictures } from '../components/pictures/usePictures.ts';
import { main as he } from '../i18n/index.ts';
import { pictures as hp } from '../i18n/index.ts';
import type { PictureView } from '../lib/api.ts';
import { plural } from '../lib/format.ts';
import { useToast } from '../lib/hooks.tsx';
import { imageUrl } from '../lib/pictures.ts';

export function PicturesScreen() {
  const toast = useToast();
  const lib = usePictures();
  const [open, setOpen] = useState<PictureView | null>(null);
  const adding = useAddPictures((added) => {
    toast(added.length === 1 ? hp.library.added : hp.library.addedMany(added.length));
    lib.setTyped(''); lib.refetch();
    // One picture: its words are asked for at once, while the owner is looking at it.
    if (added.length === 1) setOpen(added[0]!);
  });
  const t = hp.library;
  return (
    <>
      <ScreenHeader title={t.title} />
      <FilesSubnav />
      <div>
        <p className="footnote picture-intro">{t.intro}</p>
        <PictureAdder adding={adding} multiple />
      </div>
      {lib.limits && !lib.limits.sendable ? <InfoStrip tone="warn"><p>{t.notSendable}</p></InfoStrip> : null}
      {lib.loading && !lib.loaded ? <Loading label={he.shell.loading} /> : null}
      {lib.error ? <ErrorState title={he.errors.loadFailed} onRetry={lib.refetch} retryLabel={he.errors.retry} /> : null}
      <div>
      {lib.loaded && (lib.total > 0 || lib.q !== '') ? (
        <div className="picture-search">
          <TextField label={t.search} type="search" value={lib.typed} onChange={(e) => lib.setTyped(e.currentTarget.value)} />
          <p className="footnote" role="status">{lib.total > 0 ? t.shown(lib.pictures.length, lib.total) : ''}</p>
        </div>
      ) : null}
      {lib.loaded && lib.total === 0 ? (lib.q === '' ? <EmptyState title={t.empty} body={t.emptyBody} />
        : <EmptyState title={t.noMatch} action={<Button variant="secondary" onClick={() => lib.setTyped('')}>{t.clearSearch}</Button>} />) : null}
      <ul className="picture-grid">
        {lib.pictures.map((p) => (
          <li key={p.id}>
            <button type="button" className="picture-tile" aria-label={t.open(p.name)} onClick={() => setOpen(p)}>
              <span className="picture-tile__shot"><img src={imageUrl(p.id)} alt="" loading="lazy" /></span>
              <span className="picture-tile__name"><bdi>{p.name}</bdi></span>
              <span className="picture-tile__alt">{p.altText ? <bdi>{p.altText}</bdi> : <span className="picture-tile__missing">{t.missingAlt}</span>}</span>
              <span className="picture-tile__used">{p.usedIn > 0 ? plural(p.usedIn, t.used) : t.unused}</span>
            </button>
          </li>
        ))}
      </ul>
      </div>
      {lib.hasMore ? <Button variant="secondary" loading={lib.loadingMore} onClick={() => void lib.loadMore()}>{t.more}</Button> : null}
      {lib.moreFailed ? <p role="alert" className="field__error">{he.errors.loadFailed}</p> : null}
      {open ? <PictureDetails key={open.id} picture={open} onClose={() => setOpen(null)} onChanged={lib.refetch} /> : null}
    </>
  );
}
