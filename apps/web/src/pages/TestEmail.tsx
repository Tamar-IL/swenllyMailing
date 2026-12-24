/**
 * apps/web/src/pages/TestEmail.tsx — `/setup/test-email`, where setup step ④ lands (critic 77 P3-S2).
 *
 * The row says "מחכה לאישור שהגיע", so this screen shows exactly that item: the test send that left
 * and is not confirmed yet, with the address it really went to and its "הגיע" button
 * (`POST /api/test-sends/:id/confirm`, the same evidence the dialog stores). It reads the setup state
 * itself (`step.pendingTest`), so the row and this screen cannot disagree. With nothing waiting, the
 * owner can send a neutral test from here.
 */
import { useState } from 'react';
import { Button, EmptyState, ErrorState, Loading } from '../components/primitives.tsx';
import { ScreenHeader, InfoStrip } from '../components/status.tsx';
import { TestSendButton } from '../components/testSend.tsx';
import { Machine } from '../lib/bidi.tsx';
import { main as he } from '../i18n/index.ts';
import { setupWords as hs } from '../i18n/index.ts';
import { api } from '../lib/api.ts';
import { codeOf, fallbackMessage } from '../lib/ft2.ts';
import { useSetup } from '../lib/setup.tsx';

export function TestEmailScreen() {
  const { status, setup, refetch } = useSetup();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [confirmed, setConfirmed] = useState(false);

  const pending = setup?.steps.find((s) => s.step === 'test_email')?.pendingTest ?? null;

  const confirm = async (id: string) => {
    if (busy) return;
    setBusy(true); setError(null);
    try {
      await api(`/api/test-sends/${id}/confirm`, { method: 'POST' });
      setConfirmed(true);
      refetch();
    } catch (err) {
      setError(codeOf(err) === 'test_send_not_sent' ? he.testSend.notSentYet
        : codeOf(err) === 'owner_only' ? he.testSend.ownerOnly : fallbackMessage(err, he.testSend.confirmFailed));
    } finally { setBusy(false); }
  };

  const address = (to: string | null) => (to ? <Machine key="a" value={to} /> : hs.testEmailScreen.unknownAddress);
  return (
    <>
      <ScreenHeader title={hs.testEmailScreen.title} />
      <p>{hs.testEmailScreen.intro}</p>
      {confirmed && !pending ? <InfoStrip><p role="status">{hs.testEmailScreen.confirmedNow}</p></InfoStrip> : null}
      {error ? <InfoStrip tone="warn"><p role="alert">{error}</p></InfoStrip> : null}
      {status === 'loading' ? <Loading label={he.shell.loading} /> : null}
      {status === 'error' ? <ErrorState title={hs.testEmailScreen.loadFailed} onRetry={refetch} retryLabel={he.errors.retry} /> : null}
      {status === 'ready' && !pending ? (
        <EmptyState
          title={hs.testEmailScreen.empty} body={hs.testEmailScreen.emptyHint}
          action={<TestSendButton source="neutral" />}
        />
      ) : null}
      {pending ? (
        <div className="card test-pending__item" data-test-send={pending.id}>
          <p>
            {he.interpolate(pending.status === 'queued' ? hs.testEmailScreen.queued : hs.testEmailScreen.sentTo, {
              address: address(pending.sentTo),
            }).map((part, i) => <span key={i}>{part as React.ReactNode}</span>)}
          </p>
          {pending.status === 'sent' ? (
            <div className="editor-actions">
              <span>{he.testSend.arrived}</span>
              <Button variant="primary" loading={busy} onClick={() => void confirm(pending.id)}>{he.testSend.yesArrived}</Button>
            </div>
          ) : null}
        </div>
      ) : null}
    </>
  );
}
