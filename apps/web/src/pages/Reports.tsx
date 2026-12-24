/**
 * apps/web/src/pages/Reports.tsx — `/reports`: how the list moved over twelve months and how messages
 * compare. Facts only; the one thing we cannot measure is said out loud.
 *
 * The chart is two columns a month (joined, removed) on one axis. Time runs the way the
 * page reads. It is one tab stop: the arrows move between months and the line above reads the month out.
 * Every number is also in the table below it.
 */
import { useRef, useState, type KeyboardEvent } from 'react';
import { Link } from 'react-router-dom';
import { UserText } from '../lib/bidi.tsx';
import { EmptyState, ErrorState, Loading } from '../components/primitives.tsx';
import { DataTable, type Column } from '../components/data.tsx';
import { InfoStrip, ScreenHeader } from '../components/status.tsx';
import { BroadcastsSubnav } from '../components/subnav.tsx';
import { account } from '../i18n/index.ts';
const why = account.reasons;
import { main as he } from '../i18n/index.ts';
import { growth as hg } from '../i18n/index.ts';
import type { BroadcastResult, Reports } from '../lib/api.ts';
import { formatDate, formatNumber } from '../lib/format.ts';
import { currentLang, dirOf } from '../i18n/lang.ts';
import { useIsOwner, useQuery } from '../lib/hooks.tsx';

export const monthName = (key: string): string => `${hg.reports.months[Number(key.slice(5, 7)) - 1]} ${key.slice(0, 4)}`;

/** A clean top for the axis (1, 2, 5 × a power of ten), never below 4 so one person is not a full bar. */
export function axisTop(max: number): number {
  const v = Math.max(4, max);
  const p = 10 ** Math.floor(Math.log10(v));
  return [1, 2, 4, 5, 10].map((m) => m * p).find((t) => t >= v)!;
}

type Month = Reports['months'][number];

export function GrowthChart({ months }: { months: Month[] }) {
  const [active, setActive] = useState(months.length - 1);
  const refs = useRef<(HTMLButtonElement | null)[]>([]);
  const top = axisTop(Math.max(...months.flatMap((m) => [m.joined, m.left])));
  const current = months[Math.min(active, months.length - 1)]!;
  const readout = (m: Month): string =>
    he.interpolate(hg.reports.readout, { month: monthName(m.month), joined: formatNumber(m.joined), left: formatNumber(m.left) }).join('');

  const onKey = (e: KeyboardEvent) => {
    // Time runs the way the page reads: the arrow that points forward goes to the newer month.
    const [forward, back] = dirOf(currentLang()) === 'rtl' ? ['ArrowLeft', 'ArrowRight'] : ['ArrowRight', 'ArrowLeft'];
    const step = e.key === forward ? 1 : e.key === back ? -1 : 0;
    const next = e.key === 'Home' ? 0 : e.key === 'End' ? months.length - 1 : active + step;
    if (!step && e.key !== 'Home' && e.key !== 'End') return;
    e.preventDefault();
    const i = Math.max(0, Math.min(months.length - 1, next));
    setActive(i);
    refs.current[i]?.focus();
  };

  return (
    <figure className="chart">
      <ul className="chart__legend">
        <li><span className="chart__key chart__key--joined" aria-hidden />{hg.reports.joined}</li>
        <li><span className="chart__key chart__key--left" aria-hidden />{hg.reports.left}</li>
      </ul>
      <p className="chart__readout" aria-live="polite">{readout(current)}</p>
      <div className="chart__frame">
        <div className="chart__axis" aria-hidden>
          <span className="num">{formatNumber(top)}</span>
          <span className="num">{formatNumber(top / 2)}</span>
          <span className="num">0</span>
        </div>
        <div className="chart__plot" role="group" aria-label={hg.reports.chartLabel} onKeyDown={onKey}>
          {months.map((m, i) => (
            <button
              key={m.month} type="button" ref={(el) => { refs.current[i] = el; }}
              className={`chart__month${i === active ? ' is-active' : ''}`}
              tabIndex={i === active ? 0 : -1} aria-label={readout(m)}
              onFocus={() => setActive(i)} onMouseEnter={() => setActive(i)} onClick={() => setActive(i)}
            >
              <span className="chart__bars" aria-hidden>
                <span className="chart__bar chart__bar--joined" style={{ blockSize: `${(m.joined / top) * 100}%` }} />
                <span className="chart__bar chart__bar--left" style={{ blockSize: `${(m.left / top) * 100}%` }} />
              </span>
              <span className="chart__label" aria-hidden>{hg.reports.months[Number(m.month.slice(5, 7)) - 1]}</span>
              <span className="chart__year num" aria-hidden>{i === 0 || m.month.endsWith('-01') ? m.month.slice(0, 4) : ''}</span>
            </button>
          ))}
        </div>
      </div>
      <figcaption className="footnote">{hg.reports.chartHint}</figcaption>
    </figure>
  );
}

const resultColumns = <R extends BroadcastResult>(first: Column<R>): Column<R>[] => [
  first,
  { key: 'date', header: hg.reports.col.date, cell: (r) => (r.at ? <span className="num">{formatDate(r.at)}</span> : <span className="muted">—</span>) },
  { key: 'sent', header: hg.reports.col.sent, cell: (r) => <span className="num">{formatNumber(r.sent)}</span> },
  { key: 'requests', header: hg.reports.col.requests, cell: (r) => <span className="num">{formatNumber(r.fileRequests)}</span> },
  { key: 'left', header: hg.reports.col.left, cell: (r) => <span className="num">{formatNumber(r.unsubscribed)}</span> },
  { key: 'bounced', header: hg.reports.col.bounced, cell: (r) => <span className="num">{formatNumber(r.bounced)}</span> },
  { key: 'complained', header: hg.reports.col.complained, cell: (r) => <span className="num">{formatNumber(r.complained)}</span> },
];

type AutoResult = Reports['automations'][number];

/** Shown when it was asked, or once anyone answered; otherwise the owner is told it can be asked. */
export function Reasons({ data }: { data: NonNullable<Reports['reasons']> }) {
  const owner = useIsOwner();
  const total = data.counts.reduce((n, c) => n + c.count, 0);
  const most = Math.max(1, ...data.counts.map((c) => c.count));
  return (
    <section className="section" id="reasons" aria-labelledby="why-h">
      <h2 id="why-h" className="section__title">{why.title}</h2>
      {total > 0 ? (
        <>
          <p className="section__description">{why.answered(total)}</p>
          <dl className="reasons">
            {data.counts.map((c) => (
              <div key={c.reason}><dt>{why.words[c.reason] ?? c.reason}</dt><dd><span className="reasons__bar" aria-hidden><span style={{ inlineSize: `${(c.count / most) * 100}%` }} /></span><span className="num">{formatNumber(c.count)}</span></dd></div>
            ))}
          </dl>
        </>
      ) : <p className="muted">{data.asking ? why.none : why.off}</p>}
      {!data.asking && owner ? <p><Link to="/settings/removal">{why.turnOn}</Link></p> : null}
    </section>
  );
}

export function ReportsScreen() {
  const q = useQuery<Reports>('/api/reports');
  const data = q.data;
  const moved = data?.months.some((m) => m.joined || m.left || m.bounced) ?? false;

  return (
    <>
      <ScreenHeader title={hg.reports.title} />
      <BroadcastsSubnav />
      <InfoStrip><p>{hg.reports.why}</p></InfoStrip>
      {q.loading && !data ? <Loading label={he.shell.loading} /> : null}
      {q.error ? <ErrorState title={he.errors.loadFailed} onRetry={q.refetch} retryLabel={he.errors.retry} /> : null}

      {data ? (
        <>
          <section className="section" aria-labelledby="growth-h">
            <h2 id="growth-h" className="section__title">{hg.reports.growthTitle}</h2>
            <p className="stat"><span className="stat__value num">{formatNumber(data.active)}</span> <span>{hg.reports.activeNow}</span></p>
            {moved ? (
              <>
                <div className="card"><GrowthChart months={data.months} /></div>
                <details className="months">
                  <summary>{hg.reports.tableTitle}</summary>
                  <table className="months__table">
                    <caption className="visually-hidden">{hg.reports.tableTitle}</caption>
                    <thead><tr>{[hg.reports.month, hg.reports.joined, hg.reports.left, hg.reports.bounced].map((h) => <th key={h} scope="col">{h}</th>)}</tr></thead>
                    <tbody>
                      {[...data.months].reverse().map((m) => (
                        <tr key={m.month}>
                          <th scope="row">{monthName(m.month)}</th>
                          <td className="num">{formatNumber(m.joined)}</td>
                          <td className="num">{formatNumber(m.left)}</td>
                          <td className="num">{formatNumber(m.bounced)}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </details>
              </>
            ) : <p className="muted">{hg.reports.noGrowth}</p>}
          </section>

          {data.reasons ? <Reasons data={data.reasons} /> : null}

          <section className="section" aria-labelledby="bc-h">
            <h2 id="bc-h" className="section__title">{hg.reports.broadcastsTitle}</h2>
            {data.broadcasts.length === 0 ? <EmptyState title={hg.reports.noBroadcasts} /> : (
              <>
                <p className="section__description">{hg.reports.broadcastsCaption}</p>
                <DataTable caption={hg.reports.broadcastsTitle} rows={data.broadcasts} rowKey={(r) => r.id}
                  columns={resultColumns<BroadcastResult>({ key: 'subject', header: hg.reports.col.subject, primary: true, stackedAs: 'headline',
                    cell: (r) => <Link to={`/broadcasts/${r.id}`} className="cell-link"><UserText value={r.subject} /></Link> })} />
              </>
            )}
          </section>

          <section className="section" aria-labelledby="au-h">
            <h2 id="au-h" className="section__title">{hg.reports.automationsTitle}</h2>
            {data.automations.length === 0 ? <p className="muted">{hg.reports.noAutomations}</p> : (
              <DataTable<AutoResult> caption={hg.reports.automationsTitle} rows={data.automations} rowKey={(r) => r.id}
                columns={resultColumns<AutoResult>({ key: 'subject', header: hg.reports.col.subject, primary: true, stackedAs: 'headline',
                  cell: (r) => (
                    <>
                      <Link to={`/broadcasts/${r.id}`} className="cell-link"><UserText value={r.subject} /></Link>
                      <span className="cell-sub">{he.interpolate(hg.reports.step, { name: r.automation, n: r.position }).join('')}</span>
                    </>
                  ) })} />
            )}
          </section>
        </>
      ) : null}
    </>
  );
}
