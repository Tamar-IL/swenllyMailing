/**
 * apps/web/src/components/campaigns/Thumbnail.tsx — a small picture of the message.
 *
 * A designed message is the REAL render, in a frame with every sandbox permission off (no script, no form, no navigation) and
 * served under a policy that allows no network. It is asked for only when its card comes near the screen. A plain message is
 * its first lines. The picture opens the preview; it adds nothing a screen reader needs, so it is one labelled button.
 */
import { useEffect, useRef, useState } from 'react';
import { campaigns as hc } from '../../i18n/index.ts';
import { writing as hw } from '../../i18n/index.ts';
import { sampleText } from '../../lib/design.ts';
import type { CampaignRow } from '../../lib/campaigns.ts';

export function Thumbnail({ row, name, onOpen }: { row: CampaignRow; name: string; onOpen: () => void }) {
  const box = useRef<HTMLButtonElement>(null);
  const [near, setNear] = useState(false);
  const [loaded, setLoaded] = useState(false);
  useEffect(() => {
    if (near || !row.designed || !box.current) return;
    if (typeof IntersectionObserver === 'undefined') { setNear(true); return; }
    const seen = new IntersectionObserver((entries) => { if (entries.some((e) => e.isIntersecting)) setNear(true); }, { rootMargin: '300px' });
    seen.observe(box.current);
    return () => seen.disconnect();
  }, [near, row.designed]);

  return (
    <button ref={box} type="button" className="thumb" onClick={onOpen} aria-label={hc.preview.thumb(name)}>
      {row.designed ? (
        <span className={`thumb__sheet${loaded ? ' is-loaded' : ''}`} aria-hidden>
          {near ? (
            // `v` changes with the content, so an edited draft never shows an old picture.
            <iframe sandbox="" loading="lazy" tabIndex={-1} title={hc.preview.frame} onLoad={() => setLoaded(true)}
              src={`/api/broadcasts/${row.id}/preview?v=${row.contentVersion}`} />
          ) : null}
        </span>
      ) : <span className="thumb__text" dir="auto" aria-hidden>{sampleText(row.snippet ?? '', hw.preview.sampleName)}</span>}
    </button>
  );
}
