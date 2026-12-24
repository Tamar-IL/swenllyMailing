/** The plan and what was used of it. Numbers only from the server; no payment screen exists, and this says so instead of showing a button for one. */
import { currentLang } from '../../i18n/lang.ts';
import { useState } from 'react';
import { Button, ErrorState, Loading, Modal } from '../../components/primitives.tsx';
import { InfoStrip, Section } from '../../components/status.tsx';
import { fillOf, Meter } from '../../components/shell/UsageBar.tsx';
import { SendingLimit } from '../../components/SendingUsage.tsx';
import { account as ac } from '../../i18n/index.ts';
import { main as he } from '../../i18n/index.ts';
import { api, type BillingView } from '../../lib/api.ts';
import { formatBytes, formatDate, formatNumber } from '../../lib/format.ts';
import { useIsOwner, useQuery, useToast } from '../../lib/hooks.tsx';

const t = ac.plan;
const shekels = (agorot: number): string => new Intl.NumberFormat(currentLang() === 'en' ? 'en-US' : 'he-IL', { minimumFractionDigits: agorot % 100 === 0 ? 0 : 2 }).format(agorot / 100);

function Row({ label, used, reserved = 0, limit, show, limited }: { label: string; used: number; reserved?: number; limit: number; show: (n: number) => string; limited: boolean }) {
  const fill = fillOf(used + reserved, limit);
  return (
    <div className="usage-row">
      <p className="usage-row__head"><span className="field__label">{label}</span><span className="num">{limited ? t.of(show(used + reserved), show(limit)) : show(used + reserved)}</span></p>
      {limited ? <Meter label={label} used={used} reserved={reserved} limit={limit} /> : null}
      {limited && fill !== 'ok' ? <p className={`usage-row__note usage-row__note--${fill}`}>{fill === 'full' ? t.full : t.near}</p> : null}
    </div>
  );
}

export function PlanSection() {
  const toast = useToast();
  const owner = useIsOwner();   // a bookkeeper reads this screen; ending the plan is the owner's
  const billing = useQuery<BillingView>('/api/billing');
  const [asking, setAsking] = useState(false);
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState(false);
  const b = billing.data;
  if (billing.loading && !b) return <Loading label={he.shell.loading} />;
  if (!b) return <ErrorState title={he.errors.loadFailed} onRetry={billing.refetch} retryLabel={he.errors.retry} />;

  const s = b.usage.sends;
  const state = t.states[b.state] ?? { word: b.state, body: null };
  const canCancel = owner && b.enabled && !b.cancelAtPeriodEnd && b.state !== 'canceled';
  const cancel = async () => {
    setBusy(true); setFailed(false);
    try {
      const out = await api<{ ok: true; effectiveAt: string } | { ok: false }>('/api/billing/cancel', { method: 'POST', body: { confirm: true } });
      setAsking(false); billing.refetch();
      if (out.ok) toast(t.cancelDone(formatDate(out.effectiveAt)));
    } catch { setFailed(true); } finally { setBusy(false); }
  };
  return (
    <>
      <Section title={t.title}>
        {!b.enabled ? <InfoStrip>{t.off}</InfoStrip> : (
          <div className="card plan-card">
            <p className="plan-card__name"><bdi dir="auto">{b.plan.nameHe}</bdi><span className={`plan-card__state plan-card__state--${b.state}`}>{state.word}</span></p>
            {b.plan.priceAgorot > 0 ? <p>{t.price(shekels(b.plan.priceAgorot))}</p> : null}
            <p>{t.period(formatDate(b.period.start), formatDate(b.period.end))}</p>
            {b.nextCharge ? <p>{(b.nextCharge.isRetry ? t.retry : t.next)(formatDate(b.nextCharge.at), shekels(b.nextCharge.amountAgorot))}</p> : null}
            {b.paymentMethodLabel ? <p><bdi>{t.method(b.paymentMethodLabel)}</bdi></p> : null}
            {b.cancelAtPeriodEnd && b.state !== 'canceled' ? <InfoStrip tone="warn">{t.ending(formatDate(b.period.end))}</InfoStrip> : null}
            {state.body ? <InfoStrip tone="warn">{state.body}</InfoStrip> : null}
            {b.trialSendsApproved === false ? <InfoStrip>{t.review}</InfoStrip> : null}
            <p className="footnote">{t.noPayment}</p>
          </div>
        )}
      </Section>
      <Section title={t.usage}>
        <Row label={t.sends} used={s.sent} reserved={s.reserved} limit={s.limit} show={formatNumber} limited={b.enabled} />
        <dl className="usage-split">
          <div><dt>{t.sent}</dt><dd className="num">{formatNumber(s.sent)}</dd></div>
          <div><dt>{t.reserved}</dt><dd className="num">{formatNumber(s.reserved)}</dd></div>
          {b.enabled ? <div><dt>{t.left}</dt><dd className="num">{formatNumber(Math.max(0, s.limit - s.used))}</dd></div> : null}
        </dl>
        <p className="footnote">{t.reservedHelp}{b.enabled && !b.plan.isTrial && !b.cancelAtPeriodEnd ? ` ${t.resets(formatDate(b.period.end))}` : ''}</p>
        <SendingLimit />
        <Row label={t.subscribers} used={b.usage.activeSubscribers.count} limit={b.usage.activeSubscribers.limit} show={formatNumber} limited={b.enabled} />
        <Row label={t.storage} used={b.usage.storage.usedBytes} limit={b.usage.storage.limitBytes} show={formatBytes} limited />
      </Section>
      {b.enabled ? <Section title={t.whenFull}><ul className="text-list">{t.whenFullList.map((x) => <li key={x}>{x}</li>)}</ul></Section> : null}
      {canCancel ? <Section><div><Button variant="destructive" onClick={() => setAsking(true)}>{t.cancel}</Button></div></Section> : null}
      <Modal
        open={asking} title={t.cancelTitle} onClose={() => setAsking(false)}
        footer={<><Button variant="secondary" onClick={() => setAsking(false)}>{t.cancelKeep}</Button><Button variant="destructive" loading={busy} onClick={() => void cancel()}>{t.cancelDo}</Button></>}
      >
        <p>{b.state === 'active' ? t.cancelBody(formatDate(b.period.end)) : b.state === 'past_due' ? t.cancelPastDueBody : t.cancelNowBody}</p>
        {failed ? <p className="field__error" role="alert">{t.cancelFailed}</p> : null}
      </Modal>
    </>
  );
}
