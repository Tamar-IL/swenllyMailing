/**
 * apps/web/src/components/testSend.tsx — "שליחת בדיקה אליי" (doc 21 §9.5, visual 23 §7.6).
 *
 * The owner never types an address here: the screen lists the owner's own verified addresses
 * (`GET /api/test-sends/addresses`) and sends the id of one (`verifiedAddressId`), or nothing for
 * the login address. The request carries a source (draft, template, or the neutral sample) and
 * at most that id. A free-text recipient cannot be expressed by this component at all.
 *
 * The result is a state machine the server drives: queued -> sent | failed. We cannot know
 * delivery (no tracking pixels, by design), so a SENT test is not "arrived" until the owner clicks
 * "הגיע"; that click is the evidence, stored by `POST /api/test-sends/:id/confirm`.
 */
import { useEffect, useRef, useState } from 'react';
import { Button, ErrorState, Loading, Modal } from './primitives.tsx';
import { InfoStrip } from './status.tsx';
import { Machine } from '../lib/bidi.tsx';
import { useIsOwner, useMyAddress } from '../lib/hooks.tsx';
import { main as he } from '../i18n/index.ts';
import { writing as hw } from '../i18n/index.ts';
import {
  api, ApiError, type TestAddress, type TestAddresses, type TestSendView, type TestSource,
} from '../lib/api.ts';
import { codeOf, fallbackMessage, waitText } from '../lib/ft2.ts';
import { formatNumber, formatTime } from '../lib/format.ts';
import { ScreenLink } from './refused.tsx';

const POLL_MS = 2500;
/** A test that is still queued after this long stops being polled; the owner can refresh. */
const POLL_GIVE_UP_MS = 5 * 60_000;

export function testSendMessage(err: unknown): string {
  const code = codeOf(err);
  if (err instanceof ApiError && err.status === 429) {
    const minutes = Number(err.detail['retryAfterMinutes'] ?? 1);
    const when = waitText(minutes);
    return he.interpolate(err.detail['scope'] === 'day' ? he.testSend.rateDay : he.testSend.rateHour, { when }).join('');
  }
  if (code === 'address_not_verified') return he.testSend.addressNotVerified;
  if (code === 'draft_unfinished') return hw.testSend.unfinished;
  if (code === 'owner_only') return he.testSend.ownerOnly;
  return fallbackMessage(err, he.testSend.sendFailed);
}

const keyOf = (a: TestAddress): string => a.id ?? 'login';

type Result =
  | { phase: 'pick' }
  | { phase: 'tracking'; send: TestSendView; email: string; notArrived: boolean };

export function TestSendDialog({
  open, source, sourceId = null, onClose, pollMs = POLL_MS,
}: { open: boolean; source: TestSource; sourceId?: string | null; onClose: () => void; pollMs?: number }) {
  // An editor has one address, their own, and nothing to choose: a route that takes none.
  const owner = useIsOwner();
  const mine = useMyAddress();
  const [addresses, setAddresses] = useState<TestAddresses | null>(null);
  const [loadError, setLoadError] = useState(false);
  const [chosen, setChosen] = useState<string>('login');
  const [result, setResult] = useState<Result>({ phase: 'pick' });
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const inFlight = useRef(false);

  const loadAddresses = async () => {
    setLoadError(false);
    if (!owner) { setAddresses({ addresses: [{ id: null, email: mine, kind: 'login' }], limits: null }); return; }
    try {
      const out = await api<TestAddresses>('/api/test-sends/addresses');
      setAddresses(out);
      setChosen(out.addresses[0] ? keyOf(out.addresses[0]) : 'login');
    } catch { setLoadError(true); }
  };

  useEffect(() => {
    if (!open) return;
    setResult({ phase: 'pick' }); setError(null);
    void loadAddresses();
  }, [open]);

  // Follow a queued test to its end. Polling stops at sent/failed, on close, and after a while.
  const trackingId = result.phase === 'tracking' && result.send.status === 'queued' ? result.send.id : null;
  useEffect(() => {
    if (!open || trackingId === null) return undefined;
    let cancelled = false;
    const startedAt = Date.now();
    let timer: ReturnType<typeof setTimeout> | undefined;
    const tick = async () => {
      try {
        const out = await api<{ testSend: TestSendView }>(`/api/test-sends/${trackingId}`);
        if (cancelled) return;
        setResult((prev) => (prev.phase === 'tracking' && prev.send.id === trackingId ? { ...prev, send: out.testSend } : prev));
        if (out.testSend.status !== 'queued') return;
      } catch {
        if (cancelled) return;
        if (Date.now() - startedAt > POLL_GIVE_UP_MS) { setError(he.testSend.trackFailed); return; }
      }
      if (Date.now() - startedAt > POLL_GIVE_UP_MS) { setError(he.testSend.trackFailed); return; }
      timer = setTimeout(() => void tick(), pollMs);
    };
    timer = setTimeout(() => void tick(), pollMs);
    return () => { cancelled = true; if (timer) clearTimeout(timer); };
  }, [open, trackingId, pollMs]);

  const list = addresses?.addresses ?? [];
  const selected = list.find((a) => keyOf(a) === chosen) ?? list[0] ?? null;

  const send = async () => {
    if (inFlight.current || !selected) return;
    inFlight.current = true; setBusy(true); setError(null);
    try {
      const out = !owner ? await api<{ testSend: TestSendView }>(`/api/broadcasts/${sourceId}/test-to-me`, { method: 'POST' }) : await api<{ testSend: TestSendView }>('/api/test-sends', {
        method: 'POST',
        body: {
          source,
          ...(source === 'neutral' ? {} : { id: sourceId }),
          ...(selected.id ? { verifiedAddressId: selected.id } : {}),
        },
      });
      setResult({ phase: 'tracking', send: out.testSend, email: selected.email, notArrived: false });
    } catch (err) { setError(testSendMessage(err)); }
    finally { inFlight.current = false; setBusy(false); }
  };

  const confirm = async () => {
    if (inFlight.current || result.phase !== 'tracking') return;
    inFlight.current = true; setBusy(true); setError(null);
    try {
      const out = await api<{ testSend: TestSendView }>(`/api/test-sends/${result.send.id}/confirm`, { method: 'POST' });
      setResult({ ...result, send: out.testSend });
    } catch (err) {
      setError(codeOf(err) === 'test_send_not_sent' ? he.testSend.notSentYet
        : codeOf(err) === 'owner_only' ? he.testSend.ownerOnly : fallbackMessage(err, he.testSend.confirmFailed));
    } finally { inFlight.current = false; setBusy(false); }
  };

  const again = () => { setResult({ phase: 'pick' }); setError(null); void loadAddresses(); };

  const tracking = result.phase === 'tracking' ? result : null;
  return (
    <Modal
      open={open} title={he.testSend.title} onClose={onClose}
      footer={<Button variant="secondary" onClick={onClose}>{he.testSend.close}</Button>}
    >
      {tracking === null ? (
        <>
          <p>{he.testSend.sources[source]}</p>
          {addresses === null && !loadError ? <Loading label={he.testSend.loading} /> : null}
          {loadError ? <ErrorState title={he.testSend.loadFailed} onRetry={() => void loadAddresses()} retryLabel={he.errors.retry} /> : null}
          {addresses && list.length === 0 ? (
            <InfoStrip tone="warn">
              <p>{he.testSend.unverified}</p>
              <p><ScreenLink to="/settings/sending">{he.testSend.unverifiedLink}</ScreenLink></p>
            </InfoStrip>
          ) : null}
          {addresses && list.length === 1 ? (
            <p>{he.interpolate(he.testSend.onlyAddress, { email: <Machine key="e" value={list[0]!.email} /> })
              .map((part, i) => <span key={i}>{part as React.ReactNode}</span>)}</p>
          ) : null}
          {addresses && list.length > 1 ? (
            <fieldset className="radio-rows">
              <legend>{he.testSend.sendTo}</legend>
              {list.map((a) => (
                <label key={keyOf(a)}>
                  <input type="radio" name="test-address" checked={chosen === keyOf(a)} onChange={() => setChosen(keyOf(a))} />
                  <Machine value={a.email} />
                </label>
              ))}
            </fieldset>
          ) : null}
          {addresses?.limits ? (
            <p className="footnote">
              {he.interpolate(he.testSend.remaining, {
                h: formatNumber(addresses.limits.hourRemaining), d: formatNumber(addresses.limits.dayRemaining),
              }).join('')}
            </p>
          ) : null}
          {error ? <InfoStrip tone="warn"><p role="alert">{error}</p></InfoStrip> : null}
          {addresses ? (
            <div className="strip-actions">
              {selected ? (
                <Button variant="primary" loading={busy} onClick={() => void send()}>{he.testSend.send}</Button>
              ) : (
                <Button variant="primary" disabled disabledReason={he.testSend.unverified}>{he.testSend.send}</Button>
              )}
            </div>
          ) : null}
        </>
      ) : (
        <div className="test-result" aria-live="polite">
          {tracking.send.status === 'queued' ? (
            <p>{he.interpolate(he.testSend.queued, { email: <Machine key="e" value={tracking.email} /> })
              .map((part, i) => <span key={i}>{part as React.ReactNode}</span>)}</p>
          ) : null}

          {tracking.send.status === 'failed' ? (
            <>
              <p role="alert">{tracking.send.failureCode === 'retries_exhausted' ? he.testSend.failedExhausted
                : tracking.send.failureCode === 'send_unconfirmed' ? he.testSend.failedUnconfirmed
                : tracking.send.failureCode === 'picture_missing' ? he.testSend.failedPicture
                : tracking.send.failureCode === 'draft_unfinished' ? hw.testSend.unfinished : he.testSend.failed}</p>
              <div><Button variant="secondary" onClick={again}>{he.testSend.retry}</Button></div>
            </>
          ) : null}

          {tracking.send.status === 'sent' ? (
            <>
              <p>{he.interpolate(he.testSend.sent, {
                email: <Machine key="e" value={tracking.email} />,
                time: <span key="t" className="num">{formatTime(tracking.send.sentAt ?? tracking.send.requestedAt)}</span>,
              }).map((part, i) => <span key={i}>{part as React.ReactNode}</span>)}</p>
              {tracking.send.confirmedAt ? (
                <p role="status">{he.testSend.confirmed}</p>
              ) : !owner ? null : tracking.notArrived ? (
                <>
                  <p>{he.testSend.didNotArrive}</p>
                  <p>{he.testSend.didNotArriveMore} <ScreenLink to="/settings/sending">{he.testSend.myAddresses}</ScreenLink></p>
                  <div><Button variant="secondary" onClick={again}>{he.testSend.sendAgain}</Button></div>
                </>
              ) : (
                <div className="editor-actions">
                  <span>{he.testSend.arrived}</span>
                  <Button variant="primary" loading={busy} onClick={() => void confirm()}>{he.testSend.yesArrived}</Button>
                  <Button variant="secondary" onClick={() => setResult({ ...tracking, notArrived: true })}>{he.testSend.notArrived}</Button>
                </div>
              )}
            </>
          ) : null}
          {error ? <InfoStrip tone="warn"><p role="alert">{error}</p></InfoStrip> : null}
        </div>
      )}
    </Modal>
  );
}

/** The button and its dialog. A source that is not ready is a disabled button with its reason. */
export function TestSendButton({
  source, sourceId = null, label = he.testSend.button, size = 'md', disabledReason,
}: {
  source: TestSource; sourceId?: string | null; label?: string; size?: 'sm' | 'md';
  disabledReason?: string | undefined;
}) {
  const [open, setOpen] = useState(false);
  if (!useIsOwner() && source !== 'draft') return null;
  return (
    <>
      {disabledReason
        ? <Button variant="secondary" size={size} disabled disabledReason={disabledReason}>{label}</Button>
        : <Button variant="secondary" size={size} onClick={() => setOpen(true)}>{label}</Button>}
      <TestSendDialog open={open} source={source} sourceId={sourceId} onClose={() => setOpen(false)} />
    </>
  );
}
