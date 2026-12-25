/**
 * apps/web/src/pages/Reports.tsx — `/reports`: what went out in a period, what came of it, and how the list moved.
 *
 * Facts only, each with the same number a period earlier. What we cannot measure is said out loud, once, near the top. The
 * period is in the address, so a report can be bookmarked and the back button works.
 */
import { useState, type ReactNode } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import { UserText } from '../lib/bidi.tsx';
import { Button, ErrorState, Loading } from '../components/primitives.tsx';
import { DataTable, type Column } from '../components/data.tsx';
import { InfoStrip, ScreenHeader } from '../components/status.tsx';
import { BroadcastsSubnav } from '../components/subnav.tsx';
import { GrowthChart } from '../components/reports/GrowthChart.tsx';
import { formatDate, formatNumber } from '../lib/format.ts';
import { useAccess } from '../lib/access.ts';
import { useIsOwner, useQuery } from '../lib/hooks.tsx';
import {
  bucketLabel, compare, compareCount, dayLabel, RANGES, rangeQuery, readRange, reportError, share, signed,
  type GroupRow, type MailingRow, type Numbers, type Range, type Report, type StepRow,
} from '../lib/reports.ts';
import { main as he } from '../i18n/index.ts';
import { reports as t } from '../i18n/index.ts';
import { account } from '../i18n/index.ts';
const why = account.reasons;

const FIRST = 10, MORE = 25;
/** Below this, a share says more about chance than about a mailing. The server ranks by the same number. */
const MIN_TO_RANK = 50;
const N = ({ n }: { n: number }) => <span className="num">{formatNumber(n)}</span>;

export function ReportsScreen() {
  const [params, setParams] = useSearchParams();
  const range = readRange(params), query = rangeQuery(range);
  const q = useQuery<Report>(`/api/reports?${query}`);
  const data = q.data, refused = q.error ? reportError(q.error) : null;
  const choose = (r: Range) => setParams(new URLSearchParams(rangeQuery(r)));

  return (
    <>
      <ScreenHeader title={t.page.title} />
      <BroadcastsSubnav />
      <RangePicker range={range} refused={refused} onChoose={choose} />
      {q.loading ? <Loading label={data ? t.page.updating : he.shell.loading} /> : null}
      {q.error && !refused ? <ErrorState title={t.page.loadFailed} onRetry={q.refetch} retryLabel={t.page.retry} /> : null}
      {data && !q.loading && !q.error ? (
        <>
          <p className="report__period"><strong>{t.page.period(dayLabel(data.period.from), dayLabel(data.period.to))}</strong>{' '}
            <span className="muted">{t.page.compared(dayLabel(data.period.previous.from), dayLabel(data.period.previous.to))}</span></p>
          <Sent data={data} />
          <InfoStrip><strong>{t.measured.title}.</strong> {t.measured.body}</InfoStrip>
          {data.mailings.totals.mailings > 0 ? <Highlights data={data} /> : null}
          <Growth key={query} data={data} query={query} />
          {data.reasons ? <Reasons data={data.reasons} /> : null}
          {data.mailings.rows.length > 0 ? <Mailings key={`m-${query}`} data={data} query={query} /> : null}
          <Groups data={data} query={query} />
          <Automations rows={data.automations} />
        </>
      ) : null}
    </>
  );
}

function RangePicker({ range, refused, onChoose }: { range: Range; refused: string | null; onChoose: (r: Range) => void }) {
  const [open, setOpen] = useState(range.range === 'custom');
  const [from, setFrom] = useState(range.from), [to, setTo] = useState(range.to), [missing, setMissing] = useState(false);
  const problem = missing ? t.errors['range_invalid']! : refused;
  return (
    <div className="report__range">
      <div className="tabs tabs--chips" role="group" aria-label={t.page.rangeLabel}>
        {RANGES.map((r) => {
          const on = r === 'custom' ? open : !open && range.range === r;
          return (
            <button key={r} type="button" aria-pressed={on} className={`tab tab--chip${on ? ' is-active' : ''}`}
              onClick={() => { if (r === 'custom') { setOpen(true); return; } setOpen(false); setMissing(false); onChoose({ range: r, from: '', to: '' }); }}>{t.page.ranges[r]}</button>
          );
        })}
      </div>
      {open ? (
        <form className="report__dates" noValidate onSubmit={(e) => { e.preventDefault(); const ok = from !== '' && to !== ''; setMissing(!ok); if (ok) onChoose({ range: 'custom', from, to }); }}>
          <label>{t.page.from}<input type="date" className="input" value={from} aria-invalid={problem ? true : undefined} aria-describedby={problem ? 'range-problem' : undefined} onChange={(e) => setFrom(e.currentTarget.value)} /></label>
          <label>{t.page.to}<input type="date" className="input" value={to} aria-invalid={problem ? true : undefined} aria-describedby={problem ? 'range-problem' : undefined} onChange={(e) => setTo(e.currentTarget.value)} /></label>
          <Button type="submit" variant="secondary">{t.page.show}</Button>
        </form>
      ) : null}
      {problem ? <p id="range-problem" className="field__error" role="alert">{problem}</p> : null}
    </div>
  );
}

function Block({ id, title, note, action, children }: { id: string; title: string; note?: string | undefined; action?: ReactNode; children: ReactNode }) {
  return (
    <section className="section" aria-labelledby={id}>
      <div className="section__head"><h2 id={id} className="section__title">{title}</h2>{action ? <div className="section__action">{action}</div> : null}</div>
      {note ? <p className="section__description">{note}</p> : null}
      {children}
    </section>
  );
}
/** For owners: an editor does not take data out (`editorAccess.ts`). */
const Download = ({ part, query, what }: { part: string; query: string; what: string }) => (!useIsOwner() ? null :
  <a className="btn btn--text btn--sm" download href={`/api/reports/export.csv?part=${part}&${query}`} aria-label={t.page.downloadOf(what)}>{t.page.download}</a>
);

const MEASURES = [['delivered', 'delivered'], ['bounced', 'bounced'], ['complained', 'complained'], ['unsubscribed', 'unsubscribed'], ['requests', 'fileRequests']] as const;

function Sent({ data }: { data: Report }) {
  const { totals, previous, capped, total, rows } = data.mailings;
  if (totals.mailings === 0) return <Block id="sent-h" title={t.sent.title}><p className="muted">{t.sent.none}</p></Block>;
  const unknown = totals.sent - totals.delivered - totals.bounced;
  return (
    <Block id="sent-h" title={t.sent.title}>
      <p className="stat"><span className="stat__value">{formatNumber(totals.sent)}</span> <span>{t.sent.messages}</span></p>
      <p className="muted">{t.sent.count(totals.mailings)}{previous ? ` · ${previous.sent > 0 ? compareCount(totals.sent, previous.sent) : t.sent.noBefore}` : ''}</p>
      <table className="report__numbers">
        <caption className="visually-hidden">{t.sent.title}</caption>
        <tbody>
          {MEASURES.map(([word, key]) => {
            const change = compare({ n: totals[key], of: totals.sent }, previous && { n: previous[key], of: previous.sent });
            return (
              <tr key={key}>
                <th scope="row">{t.sent[word]}<span className="cell-sub">{t.sent.help[word]}</span></th>
                <td className="report__share">{share(totals[key], totals.sent) ?? '—'}</td>
                <td><N n={totals[key]} />{change ? <span className="cell-sub">{change}</span> : null}</td>
              </tr>
            );
          })}
        </tbody>
      </table>
      {unknown > 0 ? <p className="footnote">{t.sent.waiting(formatNumber(unknown))}</p> : null}
      {capped ? <p className="footnote">{t.sent.capped(rows.length, total)}</p> : null}
      {previous === null ? <p className="footnote">{t.sent.notCompared}</p> : null}
    </Block>
  );
}

function Highlights({ data }: { data: Report }) {
  const h = data.highlights, find = (id: string | null) => data.mailings.rows.find((r) => r.id === id);
  const named: [string, MailingRow | undefined, (r: MailingRow) => string][] = [
    [t.best.requested, find(h.mostRequested), (r) => t.best.requestedOf(share(r.fileRequests, r.sent)!)],
    [t.best.left, find(h.mostLeft), (r) => t.best.leftOf(share(r.unsubscribed, r.sent)!)],
    [t.best.bounced, find(h.mostBounced), (r) => t.best.bouncedOf(share(r.bounced, r.sent)!)],
  ];
  const shown = named.filter((x) => x[1]);
  return (
    <Block id="best-h" title={t.best.title}>
      {h.ranked < 2 ? <p className="muted">{t.best.few(MIN_TO_RANK)}</p> : (
        <>
          {shown.length > 0 ? (
            <dl className="report__best">
              {shown.map(([label, r, say]) => (
                <div key={label}><dt>{label}</dt><dd><Link to={`/broadcasts/${r!.id}`} className="cell-link"><UserText value={r!.subject} /></Link><span className="cell-sub">{say(r!)}</span></dd></div>
              ))}
            </dl>
          ) : null}
          {h.nobodyLeft > 0 ? <p>{t.best.quiet(h.nobodyLeft, h.ranked)}</p> : null}
          {shown.length === 0 && h.nobodyLeft === 0 ? <p className="muted">{t.best.nothing}</p> : null}
          <p className="footnote">{t.best.how}</p>
        </>
      )}
    </Block>
  );
}

function Growth({ data, query }: { data: Report; query: string }) {
  const { buckets, totals, previous } = data.growth, grain = data.period.grain;
  const moved = buckets.some((b) => b.joined || b.left || b.bounced);
  const net = (m: { joined: number; left: number; bounced: number }): number => m.joined - m.left - m.bounced;
  return (
    <Block id="growth-h" title={t.growth.title} action={<Download part="growth" query={query} what={t.growth.downloadWhat} />}>
      <p className="stat"><span className="stat__value">{formatNumber(data.active)}</span> <span>{t.growth.active}</span></p>
      <dl className="report__moves">
        {(['joined', 'left', 'bounced'] as const).map((k) => <div key={k}><dt>{t.growth[k]}</dt><dd><N n={totals[k]} /><span className="cell-sub">{t.growth.before(formatNumber(previous[k]))}</span></dd></div>)}
        <div><dt>{t.growth.net}</dt><dd><bdi dir="ltr" className="num">{signed(net(totals))}</bdi><span className="cell-sub">{t.sent.before} <bdi dir="ltr" className="num">{signed(net(previous))}</bdi></span></dd></div>
      </dl>
      {moved ? (
        <>
          <GrowthChart buckets={buckets} grain={grain} />
          <details className="months">
            <summary>{t.growth.table}</summary>
            <table className="months__table">
              <caption className="visually-hidden">{t.growth.table}</caption>
              <thead><tr>{[t.growth.when[grain]!, t.growth.joined, t.growth.left, t.growth.bounced].map((x) => <th key={x} scope="col">{x}</th>)}</tr></thead>
              <tbody>{[...buckets].reverse().map((b) => <tr key={b.from}><th scope="row">{bucketLabel(b, grain)}</th><td><N n={b.joined} /></td><td><N n={b.left} /></td><td><N n={b.bounced} /></td></tr>)}</tbody>
            </table>
          </details>
        </>
      ) : <p className="muted">{t.growth.none}</p>}
    </Block>
  );
}

export function Reasons({ data }: { data: NonNullable<Report['reasons']> }) {
  const owner = useIsOwner();
  const total = data.counts.reduce((n, c) => n + c.count, 0), most = Math.max(1, ...data.counts.map((c) => c.count));
  return (
    <Block id="why-h" title={why.title} note={total > 0 ? why.answered(total) : undefined}>
      {total > 0 ? (
        <dl className="reasons">
          {data.counts.map((c) => (
            <div key={c.reason}><dt>{why.words[c.reason] ?? c.reason}</dt><dd><span className="reasons__bar" aria-hidden><span style={{ inlineSize: `${(c.count / most) * 100}%` }} /></span><N n={c.count} /></dd></div>
          ))}
        </dl>
      ) : <p className="muted">{data.asking ? why.none : why.off}</p>}
      {!data.asking && owner ? <p><Link to="/settings/removal">{why.turnOn}</Link></p> : null}
    </Block>
  );
}

const Part = ({ n, of }: { n: number; of: number }) => <><N n={n} />{n > 0 ? <span className="cell-sub report__of">{share(n, of)}</span> : null}</>;
const numberColumns = <R extends Numbers>(): Column<R>[] => [
  { key: 'sent', header: t.list.col.sent, cell: (r) => <N n={r.sent} /> },
  ...MEASURES.map(([word, key]): Column<R> => ({ key, header: t.sent[word], cell: (r) => <Part n={r[key]} of={r.sent} /> })),
];

function Mailings({ data, query }: { data: Report; query: string }) {
  const [shown, setShown] = useState(FIRST);
  const { rows } = data.mailings, rest = rows.length - shown;
  return (
    <Block id="list-h" title={t.list.title} note={t.list.note} action={<Download part="mailings" query={query} what={t.list.title} />}>
      <DataTable<MailingRow> caption={t.list.title} rows={rows.slice(0, shown)} rowKey={(r) => r.id} columns={[
        { key: 'subject', header: t.list.col.subject, primary: true, stackedAs: 'headline', cell: (r) => <Link to={`/broadcasts/${r.id}`} className="cell-link"><UserText value={r.subject} /></Link> },
        { key: 'date', header: t.list.col.date, cell: (r) => <span className="num">{formatDate(r.at)}</span> },
        ...numberColumns<MailingRow>(),
      ]} />
      {rest > 0 ? <Button size="sm" onClick={() => setShown(shown + MORE)}>{t.list.more(Math.min(rest, MORE))}</Button> : null}
    </Block>
  );
}

function Groups({ data, query }: { data: Report; query: string }) {
  const { people } = useAccess();
  const { rows, total } = data.groups;
  if (rows.length === 0) return <Block id="groups-h" title={t.groups.title}><p className="muted">{t.groups.none}</p></Block>;
  return (
    <Block id="groups-h" title={t.groups.title} note={t.groups.note} action={<Download part="groups" query={query} what={t.groups.title} />}>
      <DataTable<GroupRow> caption={t.groups.title} rows={rows} rowKey={(g) => g.id} columns={[
        { key: 'name', header: t.groups.col.name, primary: true, stackedAs: 'headline', cell: (g) => <>{people ? <Link to={`/subscribers/groups/${g.id}`} className="cell-link"><UserText value={g.name} /></Link> : <UserText value={g.name} />}{g.archived ? <span className="muted"> {t.groups.archived}</span> : null}</> },
        { key: 'active', header: t.groups.col.active, cell: (g) => <N n={g.active} /> },
        { key: 'joined', header: t.growth.joined, cell: (g) => <N n={g.joined} /> },
        { key: 'left', header: t.growth.left, cell: (g) => <N n={g.left} /> },
        { key: 'bounced', header: t.growth.bounced, cell: (g) => <N n={g.bounced} /> },
        { key: 'mailings', header: t.groups.col.mailings, cell: (g) => <N n={g.mailings} /> },
      ]} />
      {total > rows.length ? <p className="footnote">{t.groups.capped(rows.length, total)}</p> : null}
    </Block>
  );
}

function Automations({ rows }: { rows: StepRow[] }) {
  return (
    <Block id="auto-h" title={t.automations.title} note={rows.length > 0 ? t.automations.note : undefined}>
      {rows.length === 0 ? <p className="muted">{t.automations.none}</p> : (
        <DataTable<StepRow> caption={t.automations.title} rows={rows} rowKey={(r) => r.id} columns={[
          { key: 'subject', header: t.list.col.subject, primary: true, stackedAs: 'headline',
            cell: (r) => <><Link to={`/broadcasts/${r.id}`} className="cell-link">{r.subject === '' ? t.automations.unnamed : <UserText value={r.subject} />}</Link><span className="cell-sub">{t.automations.step(r.automation, r.position)}</span></> },
          ...numberColumns<StepRow>(),
        ]} />
      )}
    </Block>
  );
}
