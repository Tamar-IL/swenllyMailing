/**
 * The real rendered message, in a fully sandboxed frame (no script, no same origin).
 *
 * Two things a plain `<iframe src>` gets wrong. Reloading it flashes white, so the next version loads in a
 * hidden frame and replaces the old one only when it is ready. And the frame cannot be read from outside,
 * so it is made tall enough for the whole message and the BOX around it scrolls: the reading position
 * survives a reload.
 */
import { useEffect, useRef, useState } from 'react';
import type { EmailDesign } from '../../lib/api.ts';

/** A generous guess of the rendered height. Too tall shows page colour below; too short scrolls inside. */
export function estimateHeight(design: EmailDesign | null | undefined, width: number): number {
  if (!design) return 1100;
  const perLine = width < 500 ? 36 : 62;
  const lines = (s: string) => s.split('\n').reduce((n, l) => n + Math.max(1, Math.ceil(l.length / perLine)), 0);
  const text = (s: string, lh = 27) => (s.trim() === '' ? 0 : lines(s) * lh);
  const tall = (p: { width: number; height: number } | undefined, w: number) => { const shown = p ? Math.min(w, width - 40, p.width) : 0; return p ? 12 + (shown * p.height) / p.width : 0; };
  const blocks = design.blocks.reduce((sum, b) => {
    const h = (() => {
      switch (b.type) {
        case 'hero': return 150 + text(b.title, 40) + text(b.subtitle) + tall(b.picture, 600);
        case 'picture': return tall(b.picture, b.size === 'full' ? 600 : b.size === 'medium' ? 380 : 220) + text(b.caption) + (b.url ? 30 : 0);
        case 'pictureText': return 60 + (width < 500 ? tall(b.picture, 520) + text(b.text) : Math.max(tall(b.picture, 230), text(b.text) * 1.8));
        case 'heading': return 20 + text(b.text, 36);
        case 'text': return 10 + text(b.text, b.size === 'large' ? 34 : 27);
        case 'list': return b.items.reduce((n, i) => n + 8 + Math.max(27, text(i)), 0);
        case 'button': return width < 500 ? 140 : 100;
        case 'callout': return 70 + text(b.text);
        case 'product': return (width < 500 ? tall(b.picture, 300) : 40) + 110 + text(b.description) + text(b.note);
        case 'coupon': return 130 + text(b.note);
        case 'event': return 160 + text(b.note);
        case 'columns': return 60 + Math.max(...b.columns.map((c) => text(c.text) * (width < 500 ? 2 : b.columns.length / 1.5)));
        case 'quote': return 50 + text(b.text, 30);
        case 'file': return width < 500 ? 340 : 280;
        case 'prices': return 60 + b.rows.reduce((n, r) => n + 26 + text(r.name) + text(r.note, 22), 0);
        case 'details': return 80 + b.rows.reduce((n, r) => n + 18 + text(r.value) * 1.5, 0);
        case 'steps': return 50 + b.rows.reduce((n, r) => n + 24 + text(r.title) + text(r.text), 0);
        case 'stats': return 90 * (width < 500 ? Math.ceil(b.rows.length / 2) : 1);
        case 'divider': return b.look === 'dots' ? 30 : 4;
        case 'spacer': return 40;
      }
    })();
    return sum + h + (b.band ? 34 : 18);
  }, 0);
  return Math.round(blocks + (width < 500 ? 420 : 340));
}

export function DesignFrame({
  src, width, title, height, thumb = false, screen = false,
}: {
  src: string;
  /** The width the message is laid out at; it is scaled down to fit the box. */
  width: number;
  title: string;
  height: number;
  /** A still picture for the gallery: no scrolling, not reachable by keyboard. */
  thumb?: boolean;
  /** A whole screen, exactly `height` tall: what stands at its bottom edge must stay there. */
  screen?: boolean;
}) {
  const box = useRef<HTMLDivElement>(null);
  const [size, setSize] = useState({ w: 0, h: 0 });
  const [shown, setShown] = useState(src);
  const stale = shown !== src;

  useEffect(() => {
    const el = box.current;
    if (!el) return undefined;
    const measure = () => setSize({ w: el.clientWidth, h: el.clientHeight });
    measure();
    if (typeof ResizeObserver === 'undefined') return undefined;
    const ro = new ResizeObserver(measure);
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  const scale = size.w > 0 ? Math.min(1, size.w / width) : 1;
  const tall = screen ? height : Math.max(height, Math.ceil(size.h / scale));
  const frames = stale ? [shown, src] : [src];
  return (
    <div className={`dframe${thumb ? ' dframe--thumb' : ''}${screen ? ' dframe--screen' : ''}`} ref={box} {...(thumb ? {} : { tabIndex: 0, role: 'group', 'aria-label': title })}>
      <div className="dframe__stage" style={{ inlineSize: `${width * scale}px`, blockSize: `${tall * scale}px` }}>
        {frames.map((url) => (
          <iframe
            key={url} src={url} title={title} sandbox="" loading={thumb ? 'lazy' : 'eager'} tabIndex={-1}
            className={`dframe__frame${stale && url === src ? ' is-loading' : ''}`}
            data-state={stale && url === src ? 'next' : 'current'}
            style={{ inlineSize: `${width}px`, blockSize: `${tall}px`, transform: `scale(${scale})` }}
            onLoad={() => { if (url === src) setShown(src); }}
          />
        ))}
      </div>
    </div>
  );
}
