/** Who works in this business. Every change is confirmed; the server protects the last owner and ends the sessions of whoever is removed. */
import { useId, useState } from 'react';
import { Link } from 'react-router-dom';
import { Button, EmailField, ErrorState, Loading, Modal } from '../../components/primitives.tsx';
import { RowMenu, type MenuItem } from '../../components/campaigns/RowMenu.tsx';
import { InfoStrip, Section } from '../../components/status.tsx';
import { teamError } from '../../components/shell/JoinDialog.tsx';
import { Machine } from '../../lib/bidi.tsx';
import { account as ac } from '../../i18n/index.ts';
import { main as he } from '../../i18n/index.ts';
import { api, type Area, type Role, type TeamInvite, type TeamMember, type TeamView } from '../../lib/api.ts';
import { AREAS } from '../../lib/access.ts';
import { roleSentence } from '../../components/refused.tsx';
import { IconCheck } from '../../components/icons.tsx';
import { formatDate, formatDateTime } from '../../lib/format.ts';
import { useAuth, useQuery, useToast } from '../../lib/hooks.tsx';

const t = ac.team;
/** The four roles, the one most teams add first at the top. */
const ROLES: Role[] = ['member', 'viewer', 'bookkeeper', 'owner'];
type Chosen = { role: Role; areas: Area[] | null };
const CAN: Record<keyof typeof t.can, readonly Role[]> = {
  send: ['owner'], manage: ['owner'], settings: ['owner'], prepare: ['owner', 'member'], people: ['owner', 'member'], reports: ['owner', 'member', 'viewer'], plan: ['owner', 'bookkeeper'],
};

function RolePicker({ value, onChange, error }: { value: Chosen; onChange: (c: Chosen) => void; error: boolean }) {
  const name = useId();
  const on = value.areas ?? AREAS;
  const toggle = (a: Area) => onChange({ role: 'member', areas: AREAS.filter((x) => (x === a) !== on.includes(x)) });
  return (
    <fieldset className="choices"><legend className="field__label">{t.inviteRole}</legend>
      {ROLES.map((r) => (
        <div key={r}>
          <label className="choice"><input type="radio" name={name} checked={value.role === r} onChange={() => onChange({ role: r, areas: null })} /><span><strong>{ac.role[r]}</strong><span className="field__help">{ac.roleExplained[r]}</span></span></label>
          {r === 'member' && value.role === 'member' ? (
            <fieldset className="role-areas" aria-describedby={`${name}-help${error ? ` ${name}-none` : ''}`}>
              <legend className="field__label">{t.areasTitle}</legend>
              {AREAS.map((a) => <label key={a} className="role-areas__one"><input type="checkbox" checked={on.includes(a)} onChange={() => toggle(a)} />{ac.areas[a]}</label>)}
              <p id={`${name}-help`} className="footnote">{t.areasHelp}</p>
              {error ? <p id={`${name}-none`} className="field__error" role="alert">{t.areasNone}</p> : null}
            </fieldset>
          ) : null}
        </div>
      ))}
    </fieldset>
  );
}
/** What the server is told: every area ticked is no limit. */
const said = (c: Chosen): { role: Role; areas?: Area[] } => (c.role === 'member' && c.areas && c.areas.length < AREAS.length ? { role: c.role, areas: c.areas } : { role: c.role });
const nothingChosen = (c: Chosen): boolean => c.role === 'member' && c.areas?.length === 0;

function Compare() {
  return (
    <details className="role-table">
      <summary>{t.compare}</summary>
      <table>
        <caption className="visually-hidden">{t.compare}</caption>
        <thead><tr><th scope="col"><span className="visually-hidden">{t.compareWhat}</span></th>{[...ROLES].reverse().map((r) => <th key={r} scope="col">{ac.role[r]}</th>)}</tr></thead>
        <tbody>
          {(Object.keys(CAN) as (keyof typeof CAN)[]).map((k) => (
            <tr key={k}><th scope="row">{t.can[k]}</th>
              {[...ROLES].reverse().map((r) => <td key={r}>{CAN[k].includes(r) ? <><IconCheck size={18} /><span className="visually-hidden">{t.yes}</span></> : <><span aria-hidden>–</span><span className="visually-hidden">{t.no}</span></>}</td>)}</tr>
          ))}
        </tbody>
      </table>
    </details>
  );
}

const ToSending = () => <Link to="/settings/sending">{t.ownerAddressLink}</Link>;
/** What the server refused, with the way to the screen that settles it. */
const Said = ({ error }: { error: string | null }) => (error ? <p className="field__error" role="alert"><span>{error} {error === ac.teamErrors['owner_address'] ? <ToSending /> : null}</span></p> : null);

function InviteDialog({ onClose, onSent }: { onClose: () => void; onSent: (v: TeamView, email: string) => void }) {
  const [email, setEmail] = useState('');
  const [chosen, setChosen] = useState<Chosen>({ role: 'member', areas: null });
  const [none, setNone] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const send = async () => {
    setNone(nothingChosen(chosen)); if (nothingChosen(chosen)) return;
    setBusy(true); setError(null);
    try { onSent(await api<TeamView>('/api/team/invites', { method: 'POST', body: { email: email.trim(), ...said(chosen) } }), email.trim()); }
    catch (err) { setError(teamError(err)); setBusy(false); }
  };
  return (
    <Modal open title={t.invite} onClose={onClose} footer={<><Button variant="secondary" onClick={onClose}>{t.keep}</Button><Button variant="primary" loading={busy} onClick={() => void send()}>{t.send}</Button></>}>
      <form onSubmit={(e) => { e.preventDefault(); void send(); }}>
        <EmailField label={t.inviteEmail} value={email} error={error} data-autofocus onChange={(e) => setEmail(e.currentTarget.value)} />
        <RolePicker value={chosen} onChange={(c) => { setChosen(c); setNone(false); }} error={none} />
        <p className="footnote">{t.inviteAbout}</p>
      </form>
    </Modal>
  );
}

function RoleDialog({ m, onClose, onSaved }: { m: TeamMember; onClose: () => void; onSaved: (v: TeamView) => Promise<void> }) {
  const [chosen, setChosen] = useState<Chosen>({ role: m.role, areas: m.areas ?? null });
  const [none, setNone] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const save = async () => {
    setNone(nothingChosen(chosen)); if (nothingChosen(chosen)) return;
    setBusy(true); setError(null);
    try { await onSaved(await api<TeamView>(`/api/team/members/${m.userId}`, { method: 'PATCH', body: said(chosen) })); }
    catch (err) { setError(teamError(err)); setBusy(false); }
  };
  const warning = chosen.role === 'owner' && m.role !== 'owner' ? t.ownerWarning : m.role === 'owner' && chosen.role !== 'owner' ? (m.you ? t.stepDownSelf : t.stepDown) : null;
  return (
    <Modal open title={t.changeTitle(m.displayName || m.email)} onClose={onClose} footer={<><Button variant="secondary" onClick={onClose}>{t.keep}</Button><Button variant="primary" loading={busy} onClick={() => void save()}>{t.saveRole}</Button></>}>
      <RolePicker value={chosen} onChange={(c) => { setChosen(c); setNone(false); }} error={none} />
      <div aria-live="polite">{warning ? <InfoStrip tone="warn">{warning}</InfoStrip> : null}</div>
      <Said error={error} />
    </Modal>
  );
}

type Ask = { title: string; body: string; label: string; danger: boolean; run: () => Promise<void> };

export function TeamSection() {
  const toast = useToast();
  const { refresh } = useAuth();
  const team = useQuery<TeamView>('/api/team');
  const [fresh, setFresh] = useState<TeamView | null>(null);
  const [inviting, setInviting] = useState(false);
  const [changing, setChanging] = useState<TeamMember | null>(null);
  const [ask, setAsk] = useState<Ask | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const view = fresh ?? team.data;

  const act = async (work: () => Promise<void>) => {
    setBusy(true); setError(null);
    try { await work(); setAsk(null); } catch (err) { setError(teamError(err)); } finally { setBusy(false); }
  };
  const answered = (v: TeamView, said: string) => { setFresh(v); toast(said); };

  if (team.loading && !view) return <Loading label={he.shell.loading} />;
  if (team.error && !view) return <ErrorState title={he.errors.loadFailed} onRetry={team.refetch} retryLabel={he.errors.retry} />;
  if (!view) return null;
  const owners = view.members.filter((m) => m.role === 'owner').length;
  const holder = view.members.find((m) => m.email.toLowerCase() === view.ownerAddress.toLowerCase()) ?? null;

  const memberItems = (m: TeamMember): MenuItem[] => {
    const name = m.displayName || m.email;
    return [
      { key: 'role', label: t.changeRole, onSelect: () => setChanging(m) },
      { key: 'remove', label: t.remove, danger: true, onSelect: () => setAsk({
        title: m.you ? t.removeSelfTitle : t.removeTitle(name), body: m.you ? t.removeSelfBody : t.removeBody, label: t.remove, danger: true,
        run: async () => {
          const out = await api<TeamView>(`/api/team/members/${m.userId}`, { method: 'DELETE' });
          if (m.you) { await refresh(); return; }
          answered(out, t.removed);
        } }) },
    ];
  };
  const resend = (i: TeamInvite) => act(async () => answered(await api<TeamView>(`/api/team/invites/${i.id}/resend`, { method: 'POST' }), t.resent));
  const cancel = (i: TeamInvite) => act(async () => answered(await api<TeamView>(`/api/team/invites/${i.id}`, { method: 'DELETE' }), t.cancelled));

  return (
    <>
      <Section title={t.members} description={t.about} action={<Button variant="primary" onClick={() => { setError(null); setInviting(true); }}>{t.invite}</Button>}>
        {error && !ask ? <p className="field__error" role="alert">{error}</p> : null}
        {holder && holder.role !== 'owner' ? <InfoStrip tone="warn">{t.ownerAddressNotOwner(view.ownerAddress)} <ToSending /></InfoStrip> : null}
        <ul className="people">
          {view.members.map((m) => (
            <li key={m.userId} className="people__row">
              <div className="people__who">
                <span className="people__name"><bdi dir="auto">{m.displayName || m.email}</bdi>{m.you ? <span className="people__you">{t.you}</span> : null}</span>
                <Machine value={m.email} />
                <span className="footnote">{t.joined(formatDate(m.joinedAt))}</span>
                {m === holder && m.role === 'owner' ? <span className="footnote">{t.ownerAddressHere} {owners > 1 ? <ToSending /> : null}</span> : null}
              </div>
              <div className="people__role"><strong>{ac.role[m.role]}</strong>
                {m.areas ? <span className="footnote">{m.areas.map((a) => ac.areas[a]).join(', ')}</span> : null}
                {m.role === 'owner' && owners === 1 ? <span className="footnote">{t.lastOwner}</span> : null}</div>
              {m.role === 'owner' && owners === 1 ? <span className="people__none" /> : <RowMenu label={t.more(m.displayName || m.email)} items={memberItems(m)} />}
            </li>
          ))}
        </ul>
        {holder ? null : <p className="footnote">{t.ownerAddressOutside(view.ownerAddress)} <ToSending /></p>}
        <dl className="role-notes">{ROLES.map((r) => <div key={r}><dt>{ac.role[r]}</dt><dd>{roleSentence(r, null)}</dd></div>)}</dl>
        <Compare />
      </Section>
      <Section title={t.invites}>
        {view.invites.length === 0 ? <p className="footnote">{t.noInvites}</p> : (
          <ul className="people">
            {view.invites.map((i) => (
              <li key={i.id} className="people__row">
                <div className="people__who"><Machine value={i.email} />
                  <span className="footnote">{ac.role[i.role]}{i.areas ? ` (${i.areas.map((a) => ac.areas[a]).join(', ')})` : ''}{i.invitedBy ? ` · ${t.invitedBy(i.invitedBy)}` : ''}</span>
                  <span className={i.expired ? 'people__expired' : 'footnote'}>{i.expired ? t.expired : t.until(formatDateTime(i.expiresAt))}</span></div>
                <div className="people__actions">
                  <Button variant="secondary" size="sm" disabled={false} onClick={() => void resend(i)}>{t.resend}</Button>
                  <Button variant="quiet" size="sm" onClick={() => void cancel(i)}>{t.cancel}</Button>
                </div>
              </li>
            ))}
          </ul>
        )}
      </Section>
      {inviting ? <InviteDialog onClose={() => setInviting(false)} onSent={(v, email) => { setInviting(false); answered(v, t.sent(email)); }} /> : null}
      {changing ? <RoleDialog m={changing} onClose={() => setChanging(null)} onSaved={async (v) => { const self = changing.you; setChanging(null); answered(v, t.roleChanged); if (self) await refresh(); }} /> : null}
      <Modal
        open={ask !== null} title={ask?.title ?? ''} onClose={() => { setAsk(null); setError(null); }}
        footer={<><Button variant="secondary" onClick={() => { setAsk(null); setError(null); }}>{t.keep}</Button><Button variant={ask?.danger ? 'destructive' : 'primary'} loading={busy} onClick={() => ask && void act(ask.run)}>{ask?.label ?? ''}</Button></>}
      >
        <p>{ask?.body}</p><Said error={error} />
      </Modal>
    </>
  );
}
