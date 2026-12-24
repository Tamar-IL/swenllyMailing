/**
 * The person's menu: who is signed in, the sign-up address and the system's state (which a wide screen also shows in the header
 * itself), settings, help, the theme and signing out. A problem with the system shows on the closed button.
 */
import { useId } from 'react';
import { Link } from 'react-router-dom';
import { Machine } from '../../lib/bidi.tsx';
import { CopyButton } from '../primitives.tsx';
import { Heartbeat } from '../status.tsx';
import { IconAlert, IconQuestion, IconSettings, IconPerson } from '../icons.tsx';
import { LanguageSwitch } from '../LanguageSwitch.tsx';
import { UsageBar } from './UsageBar.tsx';
import { account as ac } from '../../i18n/index.ts';
import { main as he } from '../../i18n/index.ts';
import type { BillingView, Heartbeat as HeartbeatData } from '../../lib/api.ts';
import { useAccess } from '../../lib/access.ts';
import { roleName } from '../refused.tsx';
import { useAuth, useMe, useTheme, type ThemeChoice } from '../../lib/hooks.tsx';
import { Popover } from './Popover.tsx';

const THEMES: ThemeChoice[] = ['system', 'light', 'dark'];

export function AccountMenu({ heartbeat, unreachable, now, billing }: { heartbeat: HeartbeatData | null; unreachable: boolean; now: Date; billing: BillingView | null }) {
  const me = useMe();
  const may = useAccess();
  const { signOut } = useAuth();
  const [theme, setTheme] = useTheme();
  const themeName = useId();
  // Only a check that failed is a problem. A quiet hour (`stale`) is not, and is not called one.
  const problem = heartbeat === null && unreachable ? ac.header.cannotCheck : null;
  // The first letter that reads as a mark on its own: a yod, a vav or a final nun is a small stroke in an empty circle.
  const initial = (me.user.displayName.trim() || me.user.email).split(/\s+/).map((w) => [...w][0] ?? '').find((c) => c !== '' && !/^[\u05D5\u05D9\u05DF]$/.test(c));
  return (
    <Popover
      className={`account-menu${problem ? ' has-problem' : ''}`} label={problem ? ac.header.menuWithProblem(problem) : ac.header.menu}
      button={<><span className="account-menu__initial" aria-hidden>{initial ?? <IconPerson size={18} />}</span>{problem ? <span className="account-menu__problem"><IconAlert size={14} /></span> : null}</>}
    >
      {(close) => (
        <>
          <div className="account-menu__who">
            <strong><bdi dir="auto">{me.user.displayName}</bdi></strong>
            <Machine value={me.user.email} />
            <span className="footnote">{roleName(me.user.role)}</span>
          </div>
          {may.address ? <div className="account-menu__part">
            <p className="field__label">{ac.header.address}</p>
            <span className="with-copy"><Machine value={me.addresses.subscribe} /><CopyButton value={me.addresses.subscribe} label={he.shell.copy} toastMessage={he.shell.copied} size={44} /></span>
            <div className={problem ? 'account-menu__alarm' : undefined}>
              <Heartbeat data={heartbeat ?? (unreachable ? { lastInboundAt: null, checkedAt: now.toISOString(), state: 'unknown' } : null)} now={now} />
            </div>
          </div> : null}
          {billing ? <div className="account-menu__part account-menu__usage"><UsageBar billing={billing} /></div> : null}
          <ul className="account-menu__links">
            {may.owner ? <li><Link to="/settings" onClick={close}><IconSettings size={20} />{ac.header.settings}</Link></li> : null}
            <li><Link to="/help" onClick={close}><IconQuestion size={20} />{ac.header.help}</Link></li>
          </ul>
          <fieldset className="account-menu__theme">
            <legend>{ac.header.theme}</legend>
            {THEMES.map((t) => (
              <label key={t}><input type="radio" name={themeName} checked={theme === t} onChange={() => setTheme(t)} /><span>{ac.header.themes[t]}</span></label>
            ))}
          </fieldset>
          <LanguageSwitch signedIn className="account-menu__theme" />
          <button type="button" className="account-menu__out" onClick={() => void signOut()}>{he.shell.signOut}</button>
        </>
      )}
    </Popover>
  );
}
