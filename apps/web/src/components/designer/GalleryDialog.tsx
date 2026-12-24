/** Where a designed message starts: a ready design, a blank page, or one of the owner's own templates. */
import { useState } from 'react';
import { Button, Loading, Modal } from '../primitives.tsx';
import { InfoStrip } from '../status.tsx';
import { DesignFrame, estimateHeight } from './DesignFrame.tsx';
import { Toggle } from './PreviewPane.tsx';
import { designer as he } from '../../i18n/index.ts';
import { pictures as hp } from '../../i18n/index.ts';
import { main } from '../../i18n/index.ts';
const shell = main.shell;
import { UserText } from '../../lib/bidi.tsx';
import type { GalleryItem, TemplateList, TemplateView } from '../../lib/api.ts';
import { useQuery } from '../../lib/hooks.tsx';

export type GalleryProps = {
  open: boolean;
  onClose: () => void;
  onPick: (item: GalleryItem) => void;
  onBlank: () => void;
  /** Absent in the template editor: only the ready designs are offered. */
  onTemplate?: (t: TemplateView) => void;
};

function Card({ src, name, onUse, height, sub }: { src: string | null; name: string; onUse: () => void; height: number; sub?: string }) {
  return (
    <li className="gallery-card">
      <div className="gallery-card__shot" aria-hidden>
        {src ? <DesignFrame src={src} width={600} height={height} title={name} thumb /> : <p className="gallery-card__text" dir="auto">{sub}</p>}
      </div>
      <p className="gallery-card__name"><UserText value={name} /></p>
      <Button variant="secondary" size="sm" aria-label={he.gallery.useNamed(name)} onClick={onUse}>{he.gallery.use}</Button>
    </li>
  );
}

function Contents({ onPick, onTemplate }: Pick<GalleryProps, 'onPick' | 'onTemplate'>) {
  const gallery = useQuery<{ items: GalleryItem[] }>('/api/design-gallery');
  const mine = useQuery<TemplateList>(onTemplate ? '/api/templates' : null);
  const [category, setCategory] = useState<string>('all');
  const [inBrand, setInBrand] = useState(true);
  const branded = inBrand && (gallery.data?.items ?? []).some((i) => i.branded);
  const items = (gallery.data?.items ?? []).filter((i) => category === 'all' || i.category === category);
  const own = (mine.data?.templates ?? []).filter((t) => !t.assistantDraft);
  return (
    <>
      <Toggle
        label={he.gallery.filter} value={category} onChange={setCategory}
        options={[['all', he.gallery.all], ...Object.entries(he.gallery.categories)]}
      />
      {gallery.data?.items.some((i) => i.branded) ? (
        <Toggle label={hp.brand.galleryLook} value={inBrand ? 'mine' : 'design'} onChange={(v) => setInBrand(v === 'mine')} options={[['mine', hp.brand.galleryMine], ['design', hp.brand.galleryOriginal]]} />
      ) : null}
      {gallery.loading && !gallery.data ? <Loading label={shell.loading} /> : null}
      {gallery.error ? <InfoStrip tone="warn"><p role="alert">{he.gallery.loadFailed}</p></InfoStrip> : null}
      <ul className="gallery-grid">
        {items.map((i) => (
          <Card key={i.key} name={he.gallery.itemName(i.key, i.name)} height={estimateHeight(i.design, 600)} src={`/api/design-gallery/preview?key=${encodeURIComponent(i.key)}${branded ? '&brand=1' : ''}`} onUse={() => onPick(branded && i.branded ? { ...i, design: i.branded } : i)} />
        ))}
      </ul>
      {onTemplate && own.length > 0 ? (
        <>
          <h4 className="gallery-mine">{he.gallery.mine}</h4>
          <ul className="gallery-grid">
            {own.map((t) => (
              <Card
                key={t.id} name={t.name} height={estimateHeight(t.design, 600)}
                src={t.design ? `/api/templates/${t.id}/preview?v=${t.contentVersion}` : null}
                sub={`${he.gallery.textTemplate}: ${t.bodyText.slice(0, 140)}`} onUse={() => onTemplate(t)}
              />
            ))}
          </ul>
        </>
      ) : null}
    </>
  );
}

export function GalleryDialog({ open, onClose, onPick, onBlank, onTemplate }: GalleryProps) {
  return (
    <Modal
      open={open} title={he.gallery.title} width={640} onClose={onClose}
      footer={(
        <>
          <Button variant="secondary" onClick={onClose}>{he.editor.close}</Button>
          <Button variant="secondary" onClick={onBlank}>{he.gallery.blank}</Button>
        </>
      )}
    >
      <Contents onPick={onPick} {...(onTemplate ? { onTemplate } : {})} />
    </Modal>
  );
}
