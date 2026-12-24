import { sending as hs } from '../i18n/index.ts';
import { useQuery } from '../lib/hooks.tsx';
import type { SendingCapacity } from '../lib/api.ts';

/** Today's use of the daily limit, under a mailing that is still going out. */
export function SendingUsage() {
  const { data } = useQuery<SendingCapacity>('/api/sending-capacity', { pollMs: 30_000 });
  if (!data) return null;
  return (
    <div className="footnote">
      <p>{hs.usage(data.usedToday, data.dailyLimit)}</p>
      {data.waitingMail > 0 ? <p>{hs.waitingMail(data.waitingMail)}</p> : null}
    </div>
  );
}
