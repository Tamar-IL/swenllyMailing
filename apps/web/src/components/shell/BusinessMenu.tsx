/** The open business, by name, and moving to another one. The server holds which is open; the page starts again after a move. */
import { useState } from 'react';
import { Button } from '../primitives.tsx';
import { IconCheck, IconChevron } from '../icons.tsx';
import { account as ac } from '../../i18n/index.ts';
import { main as he } from '../../i18n/index.ts';
import { api, type Business } from '../../lib/api.ts';
import { openBusiness } from '../../lib/business.ts';
import { useMe, useQuery } from '../../lib/hooks.tsx';
import { roleName } from '../refused.tsx';
import { JoinDialog } from './JoinDialog.tsx';
import { Popover } from './Popover.tsx';

function Businesses({ onJoin }: { onJoin: () => void }) {
  const list = useQuery<{ businesses: Business[] }>('/api/businesses');
  const [failed, setFailed] = useState(false);
  const [busy, setBusy] = useState<string | null>(null);
  const go = async (b: Business) => {
    setBusy(b.id); setFailed(false);
    try { await api('/api/businesses/switch', { method: 'POST', body: { businessId: b.id } }); openBusiness(); }
    catch { setFailed(true); setBusy(null); }
  };
  const rows = list.data?.businesses ?? [];
  return (
    <>
      <p className="popover__title">{ac.header.businessesTitle}</p>
      {list.loading && !list.data ? <p className="footnote" role="status">{he.shell.loading}</p> : null}
      {list.error ? <p className="field__error" role="alert">{ac.header.loadFailed}</p> : null}
      <ul className="business-list">
        {rows.map((b) => (
          <li key={b.id}>
            {b.active ? (
              <span className="business-list__row is-open" aria-current="true">
                <span className="business-list__name"><bdi dir="auto">{b.name}</bdi></span>
                <span className="business-list__role">{roleName(b.role)} · {ac.header.openNow}</span><IconCheck size={18} />
              </span>
            ) : (
              <button type="button" className="business-list__row" aria-label={ac.header.openBusiness(b.name)} disabled={busy !== null} onClick={() => void go(b)}>
                <span className="business-list__name"><bdi dir="auto">{b.name}</bdi></span>
                <span className="business-list__role">{roleName(b.role)}</span>
              </button>
            )}
          </li>
        ))}
      </ul>
      {failed ? <p className="field__error" role="alert">{ac.header.switchFailed}</p> : null}
      {rows.length === 1 ? <p className="footnote">{ac.header.onlyOne}</p> : null}
      <Button variant="secondary" className="popover__wide" onClick={onJoin}>{ac.header.joinWithCode}</Button>
    </>
  );
}

export function BusinessMenu() {
  const me = useMe();
  const [joining, setJoining] = useState(false);
  return (
    <>
      <Popover
        className="business-menu" align="start" label={ac.header.business(me.tenant.displayName)}
        button={<><span className="business-menu__name" dir="auto">{me.tenant.displayName}</span><IconChevron size={16} className="business-menu__arrow" /></>}
      >
        {(close) => <Businesses onJoin={() => { close(); setJoining(true); }} />}
      </Popover>
      <JoinDialog open={joining} onClose={() => setJoining(false)} />
    </>
  );
}
