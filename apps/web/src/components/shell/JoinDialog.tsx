/** A person who is already signed in adds a business, with a code that was mailed to their own address. */
import { useState } from 'react';
import { Button, Modal } from '../primitives.tsx';
import { account as ac } from '../../i18n/index.ts';
import { api, ApiError } from '../../lib/api.ts';
import { openBusiness } from '../../lib/business.ts';
import { useMe } from '../../lib/hooks.tsx';
import { InviteCodeField } from './InviteCodeField.tsx';

export const teamError = (err: unknown): string => (err instanceof ApiError ? ac.teamErrors[err.code] : undefined) ?? ac.teamErrors['failed']!;

/** The same, for the person who was invited: they cannot open the business's settings. */
export const joinError = (err: unknown): string => (err instanceof ApiError && err.code === 'owner_address' ? ac.invite.ownerAddress : teamError(err));

export function JoinDialog({ open, onClose }: { open: boolean; onClose: () => void }) {
  const me = useMe();
  const [code, setCode] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const join = async () => {
    setBusy(true); setError(null);
    try {
      const { businessId } = await api<{ businessId: string }>('/api/businesses/join', { method: 'POST', body: { code } });
      await api('/api/businesses/switch', { method: 'POST', body: { businessId } });
      openBusiness();
    } catch (err) { setError(joinError(err)); setBusy(false); }
  };
  return (
    <Modal
      open={open} title={ac.invite.addTitle} onClose={onClose}
      footer={<><Button variant="secondary" onClick={onClose}>{ac.team.keep}</Button><Button variant="primary" loading={busy} onClick={() => void join()}>{ac.invite.join}</Button></>}
    >
      <form onSubmit={(e) => { e.preventDefault(); void join(); }}>
        <p>{ac.invite.addIntro(me.user.email)}</p>
        <InviteCodeField value={code} onChange={setCode} error={error} />
      </form>
    </Modal>
  );
}
