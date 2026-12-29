/** Two quiet charts: a line that grows, and bars that compare. One hue, no grid, and every value can be reached by pointer or keyboard. Time runs left to right. */
import { useRef, useState } from 'react'

export type Point = { label: string; n: number }
export function Trend({ points, show, name }: { points: Point[]; show: (n: number) => string; name: string }) {
  const [at, setAt] = useState<number>(), box = useRef<HTMLDivElement>(null), last = points.length - 1
  const hi = Math.max(1, ...points.map((p) => p.n)) // always from zero, so a small change never looks like a big one
  const x = (i: number) => (i / Math.max(1, last)) * 100, y = (n: number) => 100 - (n / hi) * 88
  const line = points.map((p, i) => `${i ? 'L' : 'M'}${x(i).toFixed(2)} ${y(p.n).toFixed(2)}`).join(''), on = at ?? last
  const find = (px: number) => { const r = box.current!.getBoundingClientRect(); setAt(Math.max(0, Math.min(last, Math.round(((px - r.left) / r.width) * last)))) }
  return (
    <figure className="trend" dir="ltr">
      <div ref={box} className="plot" role="slider" tabIndex={0} aria-label={name} aria-valuemin={0} aria-valuemax={last} aria-valuenow={on} aria-valuetext={`${points[on].label}: ${show(points[on].n)}`}
        onPointerMove={(e) => find(e.clientX)} onPointerDown={(e) => find(e.clientX)} onPointerLeave={() => setAt(undefined)} onBlur={() => setAt(undefined)}
        onKeyDown={(e) => { const d = { ArrowLeft: -1, ArrowRight: 1 }[e.key]; if (d) { e.preventDefault(); setAt(Math.max(0, Math.min(last, on + d))) } }}>
        <svg viewBox="0 0 100 100" preserveAspectRatio="none" aria-hidden="true"><path className="fill" d={`${line}L100 100L0 100Z`} /><path className="stroke" d={line} /></svg>
        {at != null && <i className="cross" style={{ insetInlineStart: x(on) + '%' }} />}
        <i className="dot" style={{ insetInlineStart: x(on) + '%', top: y(points[on].n) + '%' }} />
        {at != null && <span className="read" style={{ insetInlineStart: `clamp(48px, ${x(on)}%, calc(100% - 48px))` }}><bdi dir="rtl">{points[on].label} <b>{show(points[on].n)}</b></bdi></span>}
      </div>
      <figcaption aria-hidden="true"><span>{points[0].label}</span><span>{points[last].label}</span></figcaption>
    </figure>
  )
}

export type Bar = { id: string; label: string; tick: string; n: number }
/** Bars for the same measure over time. `on` is the one the screen is about; the dashed line is the average of the others. */
export function Bars({ bars, on, mean, show, pick, name }: { bars: Bar[]; on: string; mean?: number; show: (n: number) => string; pick: (id: string) => void; name: string }) {
  const top = Math.max(...bars.map((b) => b.n), mean ?? 0) || 1
  return (
    <div className="bars" role="group" aria-label={name} dir="ltr">
      {mean != null && <i className="mean" style={{ '--h': mean / top } as never} />}
      {bars.map((b) => <button type="button" key={b.id} aria-current={b.id === on || undefined} aria-label={`${show(b.n)} ${b.tick}, ${b.label}`} onClick={() => pick(b.id)}><i style={{ '--h': b.n / top } as never} />{b.id === on && <b>{show(b.n)}</b>}<small>{b.tick}</small></button>)}
    </div>
  )
}
