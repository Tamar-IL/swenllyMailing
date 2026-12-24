/**
 * apps/web/src/components/reports/GrowthChart.tsx — joined and removed over the period: two columns a stretch, one axis.
 *
 * Time runs the way the page reads. The chart is one tab stop: the arrows move between stretches and the line
 * above reads each one out. The same numbers are in the table under it. No open or click is drawn, because none is measured.
 */
import { useRef, useState, type KeyboardEvent } from 'react';
import { formatNumber } from '../../lib/format.ts';
import { axisTop, bucketLabel, tickLabel, type Bucket, type Grain } from '../../lib/reports.ts';
import { reports as t } from '../../i18n/index.ts';
import { currentLang, dirOf } from '../../i18n/lang.ts';

export function GrowthChart({ buckets, grain }: { buckets: Bucket[]; grain: Grain }) {
  const [active, setActive] = useState(buckets.length - 1);
  const refs = useRef<(HTMLButtonElement | null)[]>([]);
  const last = buckets.length - 1, top = axisTop(Math.max(...buckets.flatMap((b) => [b.joined, b.left])));
  const readout = (b: Bucket): string => t.growth.readout(bucketLabel(b, grain), formatNumber(b.joined), formatNumber(b.left));
  // At most seven dates under the chart, counted back from the newest, so they never touch on a phone.
  const every = Math.ceil(buckets.length / 7);

  const onKey = (e: KeyboardEvent) => {
    // Time runs the way the page reads: the arrow that points forward goes to the newer stretch.
    const [forward, back] = dirOf(currentLang()) === 'rtl' ? ['ArrowLeft', 'ArrowRight'] : ['ArrowRight', 'ArrowLeft'];
    const step = e.key === forward ? 1 : e.key === back ? -1 : 0;
    if (!step && e.key !== 'Home' && e.key !== 'End') return;
    e.preventDefault();
    const i = Math.max(0, Math.min(last, e.key === 'Home' ? 0 : e.key === 'End' ? last : active + step));
    setActive(i);
    refs.current[i]?.focus();
  };

  return (
    <figure className="chart">
      <ul className="chart__legend">
        <li><span className="chart__key chart__key--joined" aria-hidden />{t.growth.joined}</li>
        <li><span className="chart__key chart__key--left" aria-hidden />{t.growth.left}</li>
      </ul>
      <p className="chart__readout" aria-live="polite">{readout(buckets[Math.min(active, last)]!)}</p>
      <div className="chart__frame">
        <div className="chart__axis" aria-hidden>
          <span className="num">{formatNumber(top)}</span><span className="num">{formatNumber(top / 2)}</span><span className="num">0</span>
        </div>
        <div className={`chart__plot${buckets.length > 14 ? ' chart__plot--dense' : ''}`} role="group" aria-label={t.growth.chart} onKeyDown={onKey}>
          {buckets.map((b, i) => (
            <button
              key={b.from} type="button" ref={(el) => { refs.current[i] = el; }} className={`chart__month${i === active ? ' is-active' : ''}`}
              tabIndex={i === active ? 0 : -1} aria-label={readout(b)} onFocus={() => setActive(i)} onMouseEnter={() => setActive(i)} onClick={() => setActive(i)}
            >
              <span className="chart__bars" aria-hidden>
                <span className="chart__bar chart__bar--joined" style={{ blockSize: `${(b.joined / top) * 100}%` }} />
                <span className="chart__bar chart__bar--left" style={{ blockSize: `${(b.left / top) * 100}%` }} />
              </span>
              <span className="chart__label chart__tick num" aria-hidden>{(last - i) % every === 0 ? <span>{tickLabel(b, grain)}</span> : null}</span>
            </button>
          ))}
        </div>
      </div>
      <figcaption className="footnote">{t.growth.hint}</figcaption>
    </figure>
  );
}
