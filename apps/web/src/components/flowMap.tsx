/**
 * apps/web/src/components/flowMap.tsx — the same flow as a drawing: the start at the top, steps as cards joined by lines, a
 * condition with its two ways side by side, the waits on the lines, and a plus wherever a step can stand. Nothing here is a
 * picture: it is nested lists and buttons that CSS puts in place, with logical properties only, so it mirrors with the
 * language, prints, and can be walked with the keyboard. `flowView.tsx` shows the same flow as a plain list.
 */
import { useCallback, useEffect, useLayoutEffect, useRef, useState, type ReactNode } from 'react';
import { Button } from './primitives.tsx';
import { UserText } from '../lib/bidi.tsx';
import { lasting } from './automation.tsx';
import { BrokenNote, StepIcon, StepNumbers, bareName, pathWord, question, stepTitle } from './flowView.tsx';
import { flows as hf } from '../i18n/index.ts';
import type { AutomationStep, AutomationView } from '../lib/api.ts';
import { MAIN, canStand, duringWays, insideOf, isHere, onLine, slotOf, waitBefore, type Line, type Slot } from '../lib/flow.ts';

const ZOOMS = [0.4, 0.5, 0.6, 0.75, 0.9, 1, 1.25, 1.5];
const nearest = (z: number, up: boolean): number => (up ? ZOOMS.find((x) => x > z + 0.01) ?? ZOOMS.at(-1)! : ZOOMS.findLast((x) => x < z - 0.01) ?? ZOOMS[0]!);

export type FlowMapProps = {
  automation: AutomationView;
  numbers: boolean;
  /** `false` while it is on: cards open to be read, and nothing can be added or moved. */
  editable: boolean;
  /** The step being moved. Every plus becomes "here", where the step can stand. */
  moving: AutomationStep | null;
  onOpen: (s: AutomationStep) => void;
  onAdd: (at: Slot) => void;
  onWait: (s: AutomationStep) => void;
  onPlace: (at: Slot) => void;
  onStopMoving: () => void;
  start: ReactNode;
  foot: ReactNode;
  details?: (s: AutomationStep) => ReactNode;
};

const Plus = () => <svg viewBox="0 0 16 16" width="16" height="16" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" aria-hidden="true"><path d="M8 3v10M3 8h10" /></svg>;

/** The line between two cards: a place for a new step, and the wait before the next one. */
function Gap({ map, at, next }: { map: FlowMapProps; at: Slot; next: AutomationStep | undefined }) {
  const { automation: a, moving } = map;
  const steps = a.steps;
  const after = steps.find((s) => s.id === at.afterId), parent = steps.find((s) => s.id === at.parentId);
  const wait = next ? waitBefore(steps, next) : 0;
  const says = wait > 0 ? (after?.kind === 'check' && insideOf(steps, after.id).length > 0 ? hf.map.sinceCheck(lasting(wait)!) : hf.map.wait(lasting(wait)!)) : null;
  const place = moving !== null && canStand(steps, moving, at) && !isHere(steps, moving, at);
  const where = after ? stepTitle(after) : null;
  return (
    <div className="map-gap">
      {!map.editable ? null : moving !== null ? (place ? (
        <button type="button" className="map-here" onClick={() => map.onPlace(at)}
          aria-label={where !== null ? hf.map.hereAfter(where) : parent ? hf.map.hereInWay(pathWord(at.path!), question(parent.condition!)) : hf.map.hereFirst}>{hf.map.here}</button>
      ) : null) : (
        <button type="button" className="map-plus" onClick={() => map.onAdd(at)}
          aria-label={where !== null ? hf.map.addAfter(where) : parent ? hf.map.addInWay(pathWord(at.path!), question(parent.condition!)) : hf.map.addFirst}><Plus /></button>
      )}
      {says === null || !next ? null : (
        map.editable && moving === null
          ? <button type="button" className="map-wait" aria-label={hf.map.waitEdit(says, stepTitle(next))} onClick={() => map.onWait(next)}>{says}</button>
          : <span className="map-wait">{says}</span>
      )}
      {next && duringWays(steps, next) ? <p className="map-note">{hf.map.meanwhile(lasting(next.delayMinutes))}</p> : null}
    </div>
  );
}

function StepCard({ map, step: s }: { map: FlowMapProps; step: AutomationStep }) {
  return (
    <div className={`map-card map-card--${s.kind}${map.moving?.id === s.id ? ' is-moving' : ''}`} data-step={s.id}>
      <p className="map-card__kind"><StepIcon kind={s.kind} /> {s.number === null ? hf.step.kinds[s.kind] : hf.flow.messageNumber(s.number)}</p>
      <h3 className="map-card__title">
        <button type="button" className="map-card__open" aria-haspopup="dialog" disabled={map.moving !== null} onClick={() => map.onOpen(s)}>
          {s.kind === 'message' ? <UserText value={bareName(s.subject)} /> : stepTitle(s)}
        </button>
      </h3>
      {s.note ? <p className="map-card__note">{hf.step.noteIs(s.note)}</p> : null}
      <BrokenNote step={s} />
      {map.details?.(s)}
      {map.numbers ? <StepNumbers step={s} /> : null}
    </div>
  );
}

function LineView({ map, at }: { map: FlowMapProps; at: Line }) {
  const steps = map.automation.steps, line = onLine(steps, at);
  return (
    <>
      {line.length === 0 ? null : (
        <ol className="map-line">
          {line.map((s) => (
            <li key={s.id} className="map-item">
              <Gap map={map} at={slotOf(steps, s)} next={s} />
              <StepCard map={map} step={s} />
              {s.kind === 'check' ? (
                <>
                  <div className="map-ways">
                    {(['yes', 'no'] as const).map((path) => {
                      const label = path === 'yes' ? hf.check.pathYes : hf.check.pathNo;
                      return (
                        <div key={path} role="group" className={`map-way map-way--${path}`} aria-label={hf.step.placeIn(pathWord(path), question(s.condition!))}>
                          <p className="map-way__label" aria-hidden>{label}</p>
                          <LineView map={map} at={{ parentId: s.id, path }} />
                        </div>
                      );
                    })}
                  </div>
                  <p className="visually-hidden">{hf.check.rejoin}</p>
                </>
              ) : null}
            </li>
          ))}
        </ol>
      )}
      <Gap map={map} at={{ ...at, afterId: line.at(-1)?.id ?? null }} next={undefined} />
    </>
  );
}

export function FlowMap(map: FlowMapProps) {
  const [zoom, setZoom] = useState(1);
  const scroll = useRef<HTMLDivElement>(null), canvas = useRef<HTMLDivElement>(null), stop = useRef<HTMLDivElement>(null);
  const { moving } = map;

  /** The drawing in the middle, whichever way the page runs. */
  const centre = useCallback(() => {
    const box = scroll.current;
    if (!box) return;
    const spare = (box.scrollWidth - box.clientWidth) / 2;
    box.scrollLeft = getComputedStyle(box).direction === 'rtl' ? -spare : spare;
  }, []);
  const fit = useCallback((least: number) => {
    const box = scroll.current, inner = canvas.current;
    if (!box || !inner || box.clientWidth === 0) return;
    const drawn = inner.firstElementChild!.getBoundingClientRect().width / (Number(inner.style.getPropertyValue('--map-zoom')) || 1);
    if (drawn > 0) setZoom(Math.max(least, Math.min(1, Math.floor((box.clientWidth - 16) / drawn * 100) / 100)));
  }, []);
  // A wide flow opens small enough to be seen whole, but never too small to read; the rest is reached by scrolling.
  useLayoutEffect(() => { fit((scroll.current?.clientWidth ?? 0) < 500 ? 0.85 : 0.6); }, [fit]);
  useLayoutEffect(centre, [zoom, centre]);

  const cancel = useRef(map.onStopMoving);
  useEffect(() => { cancel.current = map.onStopMoving; });
  useEffect(() => {
    if (moving === null) return undefined;
    stop.current?.focus();
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') cancel.current(); };
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  }, [moving]);

  const steps = map.automation.steps;
  const anywhere = moving === null || [MAIN, ...steps.filter((s) => s.kind === 'check').flatMap((s) => (['yes', 'no'] as const).map((path): Line => ({ parentId: s.id, path })))]
    .some((at) => canStand(steps, moving, at) && [null, ...onLine(steps, at).map((s) => s.id)].some((afterId) => !isHere(steps, moving, { ...at, afterId })));
  return (
    <div className="flow-map">
      <div className="flow-map__bar">
        <Button variant="secondary" size="sm" aria-label={hf.map.zoomOut} onClick={() => setZoom((z) => nearest(z, false))}><span aria-hidden>−</span></Button>
        <span className="flow-map__zoom" role="status">{hf.map.zoom(Math.round(zoom * 100))}</span>
        <Button variant="secondary" size="sm" aria-label={hf.map.zoomIn} onClick={() => setZoom((z) => nearest(z, true))}><span aria-hidden>+</span></Button>
        <Button variant="quiet" size="sm" onClick={() => { fit(ZOOMS[0]!); centre(); }}>{hf.map.fit}</Button>
      </div>
      {moving === null ? null : (
        <div className="map-moving" ref={stop} tabIndex={-1} role="group" aria-label={hf.map.move}>
          <p>{anywhere ? hf.map.moving(stepTitle(moving)) : hf.map.nowhere} {anywhere && insideOf(steps, moving.id).length > 0 ? hf.map.movingInside : null}</p>
          <Button variant="secondary" size="sm" onClick={map.onStopMoving}>{hf.map.stopMoving}</Button>
        </div>
      )}
      <div className="flow-map__scroll" ref={scroll} role="region" aria-label={hf.map.label} tabIndex={0}>
        <div className="flow-map__canvas" ref={canvas} style={{ '--map-zoom': zoom } as React.CSSProperties}>
          <div className="flow-map__drawing">
            {map.start}
            <LineView map={map} at={MAIN} />
            <p className="map-end">{hf.flow.end}</p>
            {map.foot}
          </div>
        </div>
      </div>
    </div>
  );
}

/** The start, the reasons to stop and what happens to people who come back: cards on the map that are not steps. */
export function MapNode({ kind, title, children, action }: { kind: 'start' | 'aside'; title: string; children: ReactNode; action?: { label: string; onClick: () => void } | null }) {
  return (
    <section className={`map-card map-card--${kind}`} aria-label={title}>
      <h3 className="map-card__kind">{title}</h3>
      <div className="map-card__text">{children}</div>
      {action ? <Button variant="quiet" size="sm" aria-label={`${action.label}: ${title}`} onClick={action.onClick}>{action.label}</Button> : null}
    </section>
  );
}
