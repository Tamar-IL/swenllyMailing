/** The home screen's alerts, from anywhere. Opening the panel marks what it SHOWED as seen; what arrives meanwhile stays new. */
import { Link } from 'react-router-dom';
import { cardText, cardTarget } from '../status.tsx';
import { IconBell } from '../icons.tsx';
import { account as ac } from '../../i18n/index.ts';
import { main as he } from '../../i18n/index.ts';
import { api, type Notices } from '../../lib/api.ts';
import { formatDateTime, formatNumber, formatRelative } from '../../lib/format.ts';
import { useAccess } from '../../lib/access.ts';
import { useQuery } from '../../lib/hooks.tsx';
import { useRef } from 'react';
import { Popover } from './Popover.tsx';

export function Bell({ now }: { now: Date }) {
  const may = useAccess();
  const notices = useQuery<Notices>('/api/notices', { pollMs: 60_000 });
  const unread = notices.data?.unread ?? 0;
  // The dot of a new item stays while the panel is open, though the server already counts it as seen.
  const fresh = useRef<Set<string>>(new Set());
  const seen = () => {
    const items = notices.data?.items ?? [];
    fresh.current = new Set(items.filter((i) => i.unread).map((i) => i.kind));
    if (fresh.current.size === 0) return;
    api('/api/notices/seen', { method: 'POST', body: { shown: Object.fromEntries(items.map((i) => [i.kind, i.latestAt])) } }).then(notices.refetch, () => {});
  };
  return (
    <Popover
      className="bell" label={unread > 0 ? ac.bell.openWith(unread) : ac.bell.open} onOpen={seen}
      button={<><IconBell size={22} />{unread > 0 ? <span className="bell__count num" aria-hidden>{formatNumber(unread)}</span> : null}</>}
    >
      {(close) => (
        <>
          <p className="popover__title">{ac.bell.title}</p>
          {notices.error && !notices.data ? <p className="field__error" role="alert">{ac.bell.failed}</p> : null}
          {!notices.data && !notices.error ? <p className="footnote" role="status">{he.shell.loading}</p> : null}
          {notices.data && notices.data.items.length === 0 ? <p>{ac.bell.empty}</p> : null}
          <ul className="bell__list">
            {(notices.data?.items ?? []).map((i) => (
              <li key={i.kind} className={`bell__item bell__item--${i.severity}`}>
                <Link to={cardTarget(i, may)} onClick={close}>
                  <span className="bell__text">{fresh.current.has(i.kind) ? <strong className="bell__new">{ac.bell.fresh}</strong> : null}{cardText(i)}</span>
                  <time className="footnote" dateTime={i.latestAt} title={formatDateTime(i.latestAt)}>{formatRelative(i.latestAt, now)}</time>
                </Link>
              </li>
            ))}
          </ul>
          {may.owner ? <Link className="popover__foot" to="/settings/notifications" onClick={close}>{ac.bell.settings}</Link> : null}
        </>
      )}
    </Popover>
  );
}
