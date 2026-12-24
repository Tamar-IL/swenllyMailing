import { sending as hs } from '../i18n/index.ts';
import { InfoStrip } from './status.tsx';
import { formatDateTime } from '../lib/format.ts';
import type { BroadcastReview } from '../lib/api.ts';

/** Said before the owner commits: a send that does not fit in one day. */
export function SendingPace({ pace }: { pace: BroadcastReview['pace'] }) {
  if (!pace) return null;
  if (pace.days === null) return <div className="send-pace"><InfoStrip tone="warn"><p>{hs.cannotSend}</p></InfoStrip></div>;
  // One window, but not this one, is also "not today".
  if (!pace.finishAt || (pace.days <= 1 && pace.today >= pace.people)) return null;
  const lines = hs.takesDays({ people: pace.people, days: pace.days, dailyLimit: pace.dailyLimit, today: pace.today, ahead: pace.ahead, finish: formatDateTime(pace.finishAt) });
  return <div className="send-pace"><InfoStrip tone="warn">{lines.map((l) => <p key={l}>{l}</p>)}</InfoStrip></div>;
}
