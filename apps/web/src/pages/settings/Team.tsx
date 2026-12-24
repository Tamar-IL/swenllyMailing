/** Who works in this business. Every change is confirmed; the server protects the last owner and ends the sessions of whoever is removed. */
import { useState } from 'react';
import { Link } from 'react-router-dom';
import { Button, EmailField, ErrorState, Loading, Modal } from '../../components/primitives.tsx';
import { RowMenu, type MenuItem } from '../../components/campaigns/RowMenu.tsx';
import { InfoStrip, Section } from '../../components/status.tsx';
import { teamError } from '../../components/shell/JoinDialog.tsx';
import { Machine } from '../../lib/bidi.tsx';
import { account as ac } from '../../i18n/index.ts';
import { main as he } from '../../i18n/index.ts';
import { api, type Role, type TeamInvite, type TeamMember, type TeamView } from '../../lib/api.ts';
import { formatDate, formatDateTime } from '../../lib/format.ts';
import { useAuth, useQuery, useToast } from '../../lib/hooks.tsx';

const t = ac.team;
const ROLES: Role[] = ['member', 'owner'];

function InviteDialog({ onClose, onSent }: { onClose: () => void; onSent: (v: TeamView, email: string) => void }) {
  const [email, setEmail] = useState('');
  const [role, setRole] = useState<Role>('member');
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const send = async () => {
    setBusy(true); setError(null);
    try { onSent(await api<TeamView>('/api/team/invites', { method: 'POST', body: { email: email.trim(), role } }), email.trim()); }
    catch (err) { setError(teamError(err)); setBusy(false); }
  };
  return (
    <Modal open title={t.invite} onClose={onClose} footer={<><Button variant="secondary" onClick={onClose}>{t.keep}</Button><Button variant="primary" loading={busy} onClick={() => void send()}>{t.send}</Button></>}>
      <form onSubmit={(e) => { e.preventDefault(); void send(); }}>
        <EmailField label={t.inviteEmail} value={email} error={error} data-autofocus onChange={(e) => setEmail(e.currentTarget.value)} />
        <fieldset className="choices"><legend className="field__label">{t.inviteRole}</legend>
          {ROLES.map((r) => (
            <label key={r} className="choice"><input type="radio" name="invite-role" checked={role === r} onChange={() => setRole(r)} /><span><strong>{ac.role[r]}</strong><span className="field__help">{ac.roleExplained[r]}</span></span></label>
          ))}
        </fieldset>
        <p className="footnote">{t.inviteAbout}</p>
      </form>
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
  const [ask, setAsk] = useState<Ask | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [stillReply, setStillReply] = useState(false);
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

  const memberItems = (m: TeamMember): MenuItem[] => {
    const to: Role = m.role === 'owner' ? 'member' : 'owner';
    const name = m.displayName || m.email;
    return [
      { key: 'role', label: to === 'owner' ? t.makeOwner : t.makeEditor, onSelect: () => setAsk({
        title: to === 'owner' ? t.makeOwnerTitle(name) : t.makeEditorTitle(name), body: to === 'owner' ? t.makeOwnerBody : t.makeEditorBody, label: to === 'owner' ? t.makeOwner : t.makeEditor, danger: false,
        run: async () => { answered(await api<TeamView>(`/api/team/members/${m.userId}`, { method: 'PATCH', body: { role: to } }), t.roleChanged); if (m.you) await refresh(); } }) },
      { key: 'remove', label: t.remove, danger: true, onSelect: () => setAsk({
        title: m.you ? t.removeSelfTitle : t.removeTitle(name), body: m.you ? t.removeSelfBody : t.removeBody, label: t.remove, danger: true,
        run: async () => {
          const out = await api<TeamView & { stillReplyAddress: boolean }>(`/api/team/members/${m.userId}`, { method: 'DELETE' });
          if (m.you) { await refresh(); return; }
          setStillReply(out.stillReplyAddress); answered(out, t.removed);
        } }) },
    ];
  };
  const resend = (i: TeamInvite) => act(async () => answered(await api<TeamView>(`/api/team/invites/${i.id}/resend`, { method: 'POST' }), t.resent));
  const cancel = (i: TeamInvite) => act(async () => answered(await api<TeamView>(`/api/team/invites/${i.id}`, { method: 'DELETE' }), t.cancelled));

  return (
    <>
      <Section title={t.members} description={t.about} action={<Button variant="primary" onClick={() => { setError(null); setInviting(true); }}>{t.invite}</Button>}>
        {error && !ask ? <p className="field__error" role="alert">{error}</p> : null}
        {stillReply ? <InfoStrip tone="warn">{t.stillReply} <Link to="/settings/sending">{t.stillReplyLink}</Link></InfoStrip> : null}
        <ul className="people">
          {view.members.map((m) => (
            <li key={m.userId} className="people__row">
              <div className="people__who">
                <span className="people__name"><bdi dir="auto">{m.displayName || m.email}</bdi>{m.you ? <span className="people__you">{t.you}</span> : null}</span>
                <Machine value={m.email} />
                <span className="footnote">{t.joined(formatDate(m.joinedAt))}</span>
              </div>
              <div className="people__role"><strong>{ac.role[m.role]}</strong>
                {m.role === 'owner' && owners === 1 ? <span className="footnote">{t.lastOwner}</span> : null}</div>
              {m.role === 'owner' && owners === 1 ? <span className="people__none" /> : <RowMenu label={t.more(m.displayName || m.email)} items={memberItems(m)} />}
            </li>
          ))}
        </ul>
        <dl className="role-notes">{ROLES.map((r) => <div key={r}><dt>{ac.role[r]}</dt><dd>{ac.roleExplained[r]}</dd></div>)}</dl>
      </Section>
      <Section title={t.invites}>
        {view.invites.length === 0 ? <p className="footnote">{t.noInvites}</p> : (
          <ul className="people">
            {view.invites.map((i) => (
              <li key={i.id} className="people__row">
                <div className="people__who"><Machine value={i.email} />
                  <span className="footnote">{ac.role[i.role]}{i.invitedBy ? ` · ${t.invitedBy(i.invitedBy)}` : ''}</span>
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
      <Modal
        open={ask !== null} title={ask?.title ?? ''} onClose={() => { setAsk(null); setError(null); }}
        footer={<><Button variant="secondary" onClick={() => { setAsk(null); setError(null); }}>{t.keep}</Button><Button variant={ask?.danger ? 'destructive' : 'primary'} loading={busy} onClick={() => ask && void act(ask.run)}>{ask?.label ?? ''}</Button></>}
      >
        <p>{ask?.body}</p>{error ? <p className="field__error" role="alert">{error}</p> : null}
      </Modal>
    </>
  );
}
