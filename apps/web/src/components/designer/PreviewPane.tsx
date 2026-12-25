/** The message as it will arrive: phone or computer, as a chosen reader, or as the text-only part. */
import { useEffect, useId, useRef, useState } from 'react';
import { DesignFrame, estimateHeight } from './DesignFrame.tsx';
import { designer as he } from '../../i18n/index.ts';
import { pictures as hp } from '../../i18n/index.ts';
import { designPictures } from '../../lib/pictures.ts';
import { api, type EmailDesign, type GroupView } from '../../lib/api.ts';
import { groupsOf, saveable } from '../../lib/design.ts';

/** How long typing rests before an unsaved design is drawn again. */
const LIVE_PAUSE_MS = 500;
const WIDTHS = { computer: 660, phone: 390 } as const;

export type Reader = { named: boolean; group: string; blocked?: boolean };
export function previewSrc(base: string, version: number, reader: Reader): string {
  const q = new URLSearchParams({ v: String(version) });
  if (!reader.named) q.set('name', '');
  if (reader.group !== '') q.set('group', reader.group);
  if (reader.blocked) q.set('pictures', 'off');
  return `${base}${base.includes('?') ? '&' : '?'}${q.toString()}`;
}

export function Toggle<V extends string>({ label, value, options, onChange }: {
  label: string; value: V; options: readonly (readonly [V, string])[]; onChange: (v: V) => void;
}) {
  return (
    <div className="toggle" role="group" aria-label={label}>
      {options.map(([v, text]) => (
        <button key={v} type="button" className="toggle__opt" aria-pressed={value === v} onClick={() => onChange(v)}>{text}</button>
      ))}
    </div>
  );
}

/**
 * A design nobody saved, drawn by the same server: it is handed over, and the frame asks for it by the id that comes back.
 * Handed over again whenever the reader is changed too, so an id the server has forgotten is never asked for.
 */
function useLive(design: EmailDesign | null, subject: string, reader: Reader): { shown: { src: string; bodyText: string } | null; busy: boolean; failed: boolean } {
  const ready = saveable(design);
  const key = ready ? JSON.stringify([ready, reader]) : null;
  const [shown, setShown] = useState<{ src: string; bodyText: string } | null>(null);
  const [state, setState] = useState<'idle' | 'busy' | 'failed'>('idle');
  const now = useRef({ ready, subject, reader });
  now.current = { ready, subject, reader };
  const first = useRef(true);
  useEffect(() => {
    if (key === null) { setShown(null); setState('idle'); first.current = true; return undefined; }
    let current = true;
    setState('busy');
    const timer = setTimeout(async () => {
      const { ready: d, subject: s, reader: r } = now.current;
      try {
        const out = await api<{ id: string; bodyText: string }>('/api/design/preview', { method: 'POST', body: { design: d, subject: s } });
        if (current) { setShown({ src: previewSrc(`/api/design/preview?id=${out.id}`, 0, r), bodyText: out.bodyText }); setState('idle'); }
      } catch { if (current) setState('failed'); }
    }, first.current ? 0 : LIVE_PAUSE_MS);
    first.current = false;
    return () => { current = false; clearTimeout(timer); };
  }, [key]);
  return { shown: key === null ? null : shown, busy: state === 'busy', failed: state === 'failed' };
}

export function PreviewPane({
  base, version, design, bodyText, groups, note, unsaved = null, initialWidth = 'computer',
}: {
  /** `/api/broadcasts/:id/preview`, or `null` while nothing has been saved yet. */
  base: string | null;
  /** Bumped after every successful save. */
  version: number;
  design: EmailDesign | null;
  /** The server's text part of what was last saved. */
  bodyText: string;
  groups: GroupView[];
  note?: string | null;
  /** What is on screen is not what `base` holds, and is not saved by itself: draw `design` as it is. */
  unsaved?: { subject: string } | null;
  initialWidth?: keyof typeof WIDTHS;
}) {
  const [view, setView] = useState<'design' | 'text'>('design');
  const [width, setWidth] = useState<keyof typeof WIDTHS>(() =>
    (typeof window !== 'undefined' && window.innerWidth > 0 && window.innerWidth < 640 ? 'phone' : initialWidth));
  const [reader, setReader] = useState<Reader>({ named: true, group: '' });
  const id = useId();
  const hasPictures = designPictures(design).length > 0;
  const used = design ? groupsOf(design) : [];
  // A group that no condition mentions any more must not keep filtering the preview.
  const effective = { ...reader, group: reader.group === 'none' ? (used.length ? 'none' : '') : used.includes(reader.group) ? reader.group : '', blocked: hasPictures && reader.blocked === true };

  const live = useLive(unsaved ? design : null, unsaved?.subject ?? '', effective);
  const src = unsaved ? live.shown?.src ?? null : base === null ? null : previewSrc(base, version, effective);
  const words = unsaved ? live.shown?.bodyText ?? '' : bodyText;
  const said = unsaved ? (live.failed ? he.preview.liveFailed : live.busy ? he.preview.updating : null) : note;

  return (
    <section className="preview-pane" aria-labelledby={id}>
      <h2 className="visually-hidden" id={id}>{he.preview.title}</h2>
      <div className="preview-pane__bar">
        <Toggle label={he.preview.views} value={view} onChange={setView} options={[['design', he.preview.design], ['text', he.preview.text]]} />
        {view === 'design' ? <Toggle label={he.preview.widths} value={width} onChange={setWidth} options={[['computer', he.preview.computer], ['phone', he.preview.phone]]} /> : null}
      </div>
      {view === 'design' ? (
        <div className="preview-pane__reader">
          <label>
            <span>{he.preview.reader}</span>
            <select className="input" value={reader.named ? 'named' : 'nameless'} onChange={(e) => setReader({ ...reader, named: e.currentTarget.value === 'named' })}>
              <option value="named">{he.preview.readerNamed}</option>
              <option value="nameless">{he.preview.readerNameless}</option>
            </select>
          </label>
          {used.length > 0 ? (
            <label>
              <span>{he.preview.group}</span>
              <select className="input" value={effective.group} onChange={(e) => setReader({ ...reader, group: e.currentTarget.value })}>
                <option value="">{he.preview.groupAll}</option>
                {used.map((g) => <option key={g} value={g}>{he.preview.groupIn(groups.find((x) => x.id === g)?.name ?? he.fields.audienceGone)}</option>)}
                <option value="none">{he.preview.groupNone}</option>
              </select>
            </label>
          ) : null}
        </div>
      ) : null}
      {view === 'design' && hasPictures ? (
        <div className={`blocked-view${effective.blocked ? ' is-on' : ''}`}>
          <Toggle label={hp.preview.toggle} value={effective.blocked ? 'off' : 'on'} onChange={(v) => setReader({ ...reader, blocked: v === 'off' })} options={[['on', hp.preview.shown], ['off', hp.preview.blocked]]} />
          <p className="footnote" role="status">{effective.blocked ? hp.preview.blockedNote : hp.preview.invite}</p>
        </div>
      ) : null}
      {said ? <p className="footnote" role="status">{said}</p> : null}
      {src === null ? (unsaved && (live.busy || live.failed) ? null : (
        <div className="preview-empty">
          <p><strong>{he.preview.emptyTitle}</strong></p>
          <p>{he.preview.emptyBody}</p>
        </div>
      )) : view === 'design' ? (
        <div className={`preview-pane__screen preview-pane__screen--${width}`}>
          <DesignFrame src={src} width={WIDTHS[width]} title={he.preview.frame} height={estimateHeight(design, WIDTHS[width])} />
        </div>
      ) : (
        <>
          <p className="footnote">{he.preview.textCaption}</p>
          <pre className="preview-text" dir="auto" tabIndex={0}>{words || he.preview.textEmpty}</pre>
        </>
      )}
    </section>
  );
}
