/** Where a designed message starts: a ready design, a blank page, or one of the owner's own templates. */
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { Button, Loading, Modal, TextField } from '../primitives.tsx';
import { InfoStrip } from '../status.tsx';
import { DesignFrame, estimateHeight } from './DesignFrame.tsx';
import { Toggle } from './PreviewPane.tsx';
import { designer as he, englishGallery } from '../../i18n/index.ts';
import { pictures as hp } from '../../i18n/index.ts';
import { main } from '../../i18n/index.ts';
const shell = main.shell;
import { UserText } from '../../lib/bidi.tsx';
import { api, type GalleryItem, type GalleryList, type GallerySummary, type TemplateList, type TemplateView } from '../../lib/api.ts';
import { findDesigns, matches, sortDesigns, type DesignSort } from '../../lib/gallery.ts';
import { useQuery } from '../../lib/hooks.tsx';

export type GalleryProps = {
  open: boolean;
  onClose: () => void;
  onPick: (item: GalleryItem) => void;
  onBlank: () => void;
  /** Absent in the template editor: only the ready designs are offered. */
  onTemplate?: (t: TemplateView) => void;
};

/** The width a thumbnail is laid out at: the message's own on a computer, so columns stand side by side. */
const WIDE = 640;
const WIDTHS = { computer: WIDE, phone: 390 } as const;
/** Own templates shown among everything; the rest are under their own topic. */
const OWN_FIRST = 4;

/** Whether the element has been near the screen. Ninety little browsers at once would hold a weak computer for seconds. */
function useSeen<E extends HTMLElement>() {
  const ref = useRef<E>(null);
  const [seen, setSeen] = useState(typeof IntersectionObserver === 'undefined');
  useEffect(() => {
    if (seen || !ref.current) return undefined;
    const io = new IntersectionObserver((e) => { if (e.some((x) => x.isIntersecting)) setSeen(true); }, { rootMargin: '300px' });
    io.observe(ref.current);
    return () => io.disconnect();
  }, [seen]);
  return { ref, seen };
}

function Card({ id, src, name, onUse, onView, height, sub, busy }: {
  id: string; src: string | null; name: string; onUse: () => void; onView?: () => void; height: number; sub?: string; busy?: boolean;
}) {
  const { ref, seen } = useSeen<HTMLDivElement>();
  return (
    <li className="gallery-card">
      <div className="gallery-card__shot" aria-hidden ref={ref}>
        {src ? (seen ? <DesignFrame src={src} width={WIDE} height={height} title={name} thumb /> : null) : <p className="gallery-card__text" dir="auto">{sub}</p>}
      </div>
      <p className="gallery-card__name">
        {onView ? <button type="button" className="gallery-card__open" data-open={id} aria-label={he.gallery.view(name)} onClick={onView}><UserText value={name} /></button> : <UserText value={name} />}
      </p>
      <Button variant="secondary" size="sm" aria-label={he.gallery.useNamed(name)} loading={busy === true} onClick={onUse}>{he.gallery.use}</Button>
    </li>
  );
}

const itemUrl = (key: string, branded: boolean): string => `/api/design-gallery/preview?key=${encodeURIComponent(key)}${branded ? '&brand=1' : ''}`;

export function GalleryDialog({ open, onClose, ...rest }: GalleryProps) {
  // Mounted only while open, so every opening starts from the whole list.
  return open ? <OpenGallery onClose={onClose} {...rest} /> : null;
}

function OpenGallery({ onClose, onPick, onBlank, onTemplate }: Omit<GalleryProps, 'open'>) {
  const gallery = useQuery<GalleryList>('/api/design-gallery');
  const mine = useQuery<TemplateList>(onTemplate ? '/api/templates' : null);
  const [category, setCategory] = useState<string>('all');
  const [search, setSearch] = useState('');
  const [sort, setSort] = useState<DesignSort>('suggested');
  const [inBrand, setInBrand] = useState(true);
  const [viewing, setViewing] = useState<GallerySummary | null>(null);
  const [width, setWidth] = useState<keyof typeof WIDTHS>(() => (window.innerWidth > 0 && window.innerWidth < 640 ? 'phone' : 'computer'));
  const [busy, setBusy] = useState<string | null>(null);
  const [failed, setFailed] = useState(false);
  const root = useRef<HTMLDivElement>(null);
  /** The scroll and the button the list is left at, to come back to. */
  const left = useRef<{ key: string; top: number } | null>(null);
  const alive = useRef(true);
  useEffect(() => { alive.current = true; return () => { alive.current = false; }; }, []);

  const hasBrand = gallery.data?.branded === true;
  const branded = inBrand && hasBrand;
  const nameOf = (i: GallerySummary): string => he.gallery.itemName(i.key, i.name);
  const all = gallery.data?.items ?? [];
  // An owner of the Hebrew screens may type "catering" all the same.
  const [also, setAlso] = useState<typeof he.gallery | null>(null);
  const latin = /[a-z]/i.test(search);
  useEffect(() => { if (latin && also === null) void englishGallery().then(setAlso, () => undefined); }, [latin, also]);
  const { items: found, how } = useMemo(() => {
    if (category === 'mine') return { items: [], how: 'all' as const };
    const here = all.filter((i) => category === 'all' || i.category === category);
    const texts = (i: GallerySummary) => ({ name: `${nameOf(i)} ${i.name} ${also?.itemName(i.key, '') ?? ''}`, words: `${i.find} ${i.subject} ${he.gallery.itemWords(i.key)} ${also?.itemWords(i.key) ?? ''}`, topic: he.gallery.categories[i.category] });
    const inTopic = findDesigns(here, search, texts);
    // A topic that does not have it is no reason to say there is none.
    const r = inTopic.how === 'all' ? inTopic : findDesigns(all, search, texts);
    // What was searched for keeps the best first, until another order is asked for.
    return { how: r.how, items: search.trim() !== '' && sort === 'suggested' ? r.items : sortDesigns(r.items, sort, nameOf) };
  },
  // eslint-disable-next-line react-hooks/exhaustive-deps
  [gallery.data, category, search, sort, also]);
  const templates = (mine.data?.templates ?? []).filter((t) => !t.assistantDraft);
  const ownFound = category !== 'all' && category !== 'mine' ? [] : templates.filter((t) => matches(search, t.name));
  const own = category === 'all' && search.trim() === '' ? ownFound.slice(0, OWN_FIRST) : ownFound;
  const shown = found.length + own.length;

  const pick = async (i: GallerySummary) => {
    if (busy) return;
    setBusy(i.key); setFailed(false);
    try {
      const { item } = await api<{ item: GalleryItem }>(`/api/design-gallery/item?key=${encodeURIComponent(i.key)}`);
      if (alive.current) onPick(branded && item.branded ? { ...item, design: item.branded } : item);
    } catch { if (alive.current) setFailed(true); }
    finally { if (alive.current) setBusy(null); }
  };
  const view = (i: GallerySummary) => { left.current = { key: i.key, top: root.current?.parentElement?.scrollTop ?? 0 }; setFailed(false); setViewing(i); };
  useLayoutEffect(() => {
    if (viewing) {
      if (root.current?.parentElement) root.current.parentElement.scrollTop = 0;
      root.current?.querySelector<HTMLElement>('[data-look]')?.focus({ preventScroll: true });
      return;
    }
    if (!left.current) return;
    if (root.current?.parentElement) root.current.parentElement.scrollTop = left.current.top;
    root.current?.querySelector<HTMLElement>(`[data-open="${left.current.key}"]`)?.focus({ preventScroll: true });
    left.current = null;
  }, [viewing]);

  const brandToggle = hasBrand ? (
    <Toggle label={hp.brand.galleryLook} value={inBrand ? 'mine' : 'design'} onChange={(v) => setInBrand(v === 'mine')} options={[['mine', hp.brand.galleryMine], ['design', hp.brand.galleryOriginal]]} />
  ) : null;
  const refused = failed ? <InfoStrip tone="warn"><p role="alert">{he.gallery.pickFailed}</p></InfoStrip> : null;

  return (
    <Modal
      open title={viewing ? nameOf(viewing) : he.gallery.title} width={1040}
      onClose={viewing ? () => setViewing(null) : onClose}
      footer={viewing ? (
        <>
          <Button variant="secondary" onClick={() => setViewing(null)}>{he.gallery.back}</Button>
          <Button variant="primary" loading={busy !== null} onClick={() => void pick(viewing)}>{he.gallery.useThis}</Button>
        </>
      ) : (
        <>
          <Button variant="secondary" onClick={onClose}>{he.editor.close}</Button>
          <Button variant="secondary" onClick={onBlank}>{he.gallery.blank}</Button>
        </>
      )}
    >
      <div className="gallery" ref={root}>
        {viewing ? (
          <div className="gallery-look">
            <div className="gallery-look__head">
              <p>{he.gallery.subject}: <strong><UserText value={viewing.subject} /></strong></p>
              {brandToggle}
              <Toggle label={he.preview.widths} value={width} onChange={setWidth} options={[['computer', he.preview.computer], ['phone', he.preview.phone]]} />
            </div>
            {refused}
            <p className="footnote" tabIndex={-1} data-look>{he.gallery.sampleNote}</p>
            <div className={`gallery-look__screen--${width}`}>
              <DesignFrame src={itemUrl(viewing.key, branded)} width={WIDTHS[width]} height={500 + viewing.blocks * (width === 'phone' ? 190 : 130)} title={he.preview.frame} />
            </div>
          </div>
        ) : null}
        {/* Kept while one is looked at: the pictures do not load twice. */}
        <div hidden={viewing !== null}>
          <div className="gallery__find">
            <TextField label={he.gallery.search} help={he.gallery.searchHelp} type="search" value={search} onChange={(e) => setSearch(e.currentTarget.value)} />
            <label className="field">
              <span className="field__label">{he.gallery.sort}</span>
              <select className="input" value={sort} onChange={(e) => setSort(e.currentTarget.value as DesignSort)}>
                {(Object.keys(he.gallery.sorts) as DesignSort[]).map((k) => <option key={k} value={k}>{he.gallery.sorts[k]}</option>)}
              </select>
            </label>
            {brandToggle}
          </div>
          <div className="gallery__cats">
            <Toggle
              label={he.gallery.filter} value={category} onChange={setCategory}
              options={[['all', he.gallery.all], ...(templates.length > 0 ? [['mine', he.gallery.mine] as const] : []), ...Object.entries(he.gallery.categories)]}
            />
          </div>
          {gallery.loading && !gallery.data ? <Loading label={shell.loading} /> : null}
          {gallery.error ? <InfoStrip tone="warn"><p role="alert">{he.gallery.loadFailed}</p></InfoStrip> : null}
          {viewing ? null : refused}
          <p className="gallery__count" role="status">{!gallery.data ? '' : shown === 0 ? he.gallery.none : own.length === 0 && how !== 'all' ? he.gallery[how](search.trim()) : shown === 1 ? he.gallery.count.one : he.gallery.count.many(shown)}</p>
          {gallery.data && (shown === 0 || how !== 'all') ? <Button variant="secondary" size="sm" onClick={() => { setSearch(''); setCategory('all'); }}>{he.gallery.clear}</Button> : null}
          {onTemplate && own.length > 0 ? (
            <>
              <h4 className="gallery-mine">{he.gallery.mine}</h4>
              <ul className="gallery-grid">
                {own.map((t) => (
                  <Card
                    key={t.id} id={t.id} name={t.name} height={estimateHeight(t.design, WIDE)}
                    src={t.design ? `/api/templates/${t.id}/preview?v=${t.contentVersion}` : null}
                    sub={`${he.gallery.textTemplate}: ${t.bodyText.slice(0, 140)}`} onUse={() => onTemplate(t)}
                  />
                ))}
              </ul>
              {found.length > 0 ? <h4 className="gallery-mine">{he.gallery.title}</h4> : null}
            </>
          ) : null}
          <ul className="gallery-grid">
            {found.map((i) => (
              <Card key={i.key} id={i.key} name={nameOf(i)} height={1100} src={itemUrl(i.key, branded)} busy={busy === i.key} onView={() => view(i)} onUse={() => void pick(i)} />
            ))}
          </ul>
        </div>
      </div>
    </Modal>
  );
}
