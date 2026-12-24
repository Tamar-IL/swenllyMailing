/**
 * apps/web/src/components/campaigns/Handover.tsx — a draft between an editor and an owner: the editor's "ready", the owner's
 * "check and send" or "give it back" with a note, and what each of them is told meanwhile.
 */
import { useRef, useState } from 'react';
import { Button, Modal, TextArea } from '../primitives.tsx';
import { InfoStrip } from '../status.tsx';
import { UserText } from '../../lib/bidi.tsx';
import { firstHour } from '../../i18n/index.ts';
import { api, type Handover } from '../../lib/api.ts';
import { formatDateTime } from '../../lib/format.ts';
import { codeOf } from '../../lib/ft2.ts';
import { useToast } from '../../lib/hooks.tsx';

export const errorText = (err: unknown): string => {
  const e = firstHour.handover.errors, code = codeOf(err);
  return code === 'content_changed' || code === 'draft_unfinished' || code === 'not_ready' ? e[code] : e.other;
};

export function HandoverStrip({ id, handover, owner, onReview, onChange }: {
  id: string; handover: Handover; owner: boolean;
  /** `null`: it cannot be sent as it is; the footer says why. */
  onReview: (() => void) | null;
  onChange: (next: Handover) => void;
}) {
  const t = firstHour.handover;
  const toast = useToast();
  const [asking, setAsking] = useState(false);
  const [note, setNote] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const inFlight = useRef(false);
  const giveBack = async () => {
    if (inFlight.current) return;
    inFlight.current = true; setBusy(true); setError(null);
    try {
      onChange(await api<Handover>(`/api/broadcasts/${id}/return`, { method: 'POST', body: { note } }));
      setAsking(false); setNote(''); toast(t.givenBack);
    } catch (err) { setError(errorText(err)); }
    finally { inFlight.current = false; setBusy(false); }
  };
  const close = () => { setAsking(false); setError(null); };
  if (handover.ready) {
    return (
      <InfoStrip tone="info">
        {owner ? (
          <>
            <p role="status">{t.forOwner(handover.ready.by ?? '')}</p>
            <p className="strip-actions">
              {onReview ? <Button variant="primary" size="sm" onClick={onReview}>{t.review}</Button> : null}
              <Button variant="secondary" size="sm" onClick={() => setAsking(true)}>{t.giveBack}</Button>
            </p>
          </>
        ) : <p role="status">{t.waiting(formatDateTime(handover.ready.at))} {t.waitingChange}</p>}
        <Modal
          open={asking} title={t.giveBackTitle} onClose={close}
          footer={(
            <>
              <Button variant="secondary" onClick={close}>{t.cancel}</Button>
              <Button variant="primary" loading={busy} onClick={() => void giveBack()}>{t.confirm}</Button>
            </>
          )}
        >
          <TextArea label={t.note} help={t.noteHelp} rows={4} maxLength={500} value={note} onChange={(e) => setNote(e.currentTarget.value)} />
          {error ? <p className="field__error" role="alert">{error}</p> : null}
        </Modal>
      </InfoStrip>
    );
  }
  if (!handover.returned) return null;
  return (
    <InfoStrip tone="warn">
      <p role="status">{t.returned(handover.returned.by ?? '')}</p>
      {handover.returned.note ? <p className="handover__note"><UserText value={handover.returned.note} /></p> : null}
    </InfoStrip>
  );
}

/** The editor's last step, in the place of the owner's send button. */
export function ReadyButton({ id, version, reason, onChange }: {
  id: string | null; version: number | null; /** Why it cannot be handed over yet. */ reason: string | null; onChange: (next: Handover) => void;
}) {
  const t = firstHour.handover;
  const toast = useToast();
  const [busy, setBusy] = useState(false);
  const inFlight = useRef(false);
  const send = async () => {
    if (inFlight.current || id === null) return;
    inFlight.current = true; setBusy(true);
    try { onChange(await api<Handover>(`/api/broadcasts/${id}/ready`, { method: 'POST', body: { contentVersion: version } })); toast(t.readyDone); }
    catch (err) { toast(errorText(err)); }
    finally { inFlight.current = false; setBusy(false); }
  };
  return reason !== null || id === null
    ? <Button variant="primary" disabled disabledReason={reason ?? t.readyBusy}>{t.ready}</Button>
    : <Button variant="primary" loading={busy} onClick={() => void send()}>{t.ready}</Button>;
}
