/** How much of the plan is used, on every screen of the owner; the page behind it says the rest. With billing off there is no limit to show. */
import { Link } from 'react-router-dom';
import { account as ac } from '../../i18n/index.ts';
import { formatNumber } from '../../lib/format.ts';
import type { BillingView } from '../../lib/api.ts';

export type Fill = 'ok' | 'near' | 'full';
export const fillOf = (used: number, limit: number): Fill => (used >= limit ? 'full' : used >= limit * 0.8 ? 'near' : 'ok');

/** `reserved` is drawn after what was sent, in a lighter tone: it is spoken for, not gone. */
export function Meter({ label, used, reserved = 0, limit }: { label: string; used: number; reserved?: number; limit: number }) {
  const pct = (v: number) => (limit <= 0 ? 100 : Math.min(100, (v / limit) * 100));
  const text = ac.plan.of(formatNumber(used + reserved), formatNumber(limit));
  return (
    <div className={`meter meter--${fillOf(used + reserved, limit)}`} role="meter" aria-label={label} aria-valuemin={0} aria-valuemax={limit} aria-valuenow={Math.min(used + reserved, limit)} aria-valuetext={text}>
      <span className="meter__used" style={{ inlineSize: `${pct(used)}%` }} />
      {reserved > 0 ? <span className="meter__held" style={{ inlineSize: `${Math.min(pct(reserved), 100 - pct(used))}%` }} /> : null}
    </div>
  );
}

export function UsageBar({ billing }: { billing: BillingView }) {
  if (!billing.enabled) return null;
  const s = billing.usage.sends;
  const fill = fillOf(s.used, s.limit);
  return (
    <Link to="/settings/plan" className="usage-bar">
      <span className="usage-bar__head"><span>{ac.plan.bar}</span><span className="num">{ac.plan.of(formatNumber(s.used), formatNumber(s.limit))}</span></span>
      <Meter label={ac.plan.sends} used={s.sent} reserved={s.reserved} limit={s.limit} />
      <span className="footnote">{fill === 'full' ? ac.plan.full : `${fill === 'near' ? `${ac.plan.near} ` : ''}${ac.plan.barLeft(Math.max(0, s.limit - s.used))}`}</span>
    </Link>
  );
}
