/** "Now, or at a date and time?" The clock is the business's, whatever zone this computer is in. */
import { useId } from 'react';
import { designer as he } from '../../i18n/index.ts';
import { account } from '../../i18n/index.ts';
const clockOf = account.clockOf;
import { businessZone } from '../../lib/zone.ts';
import { formatWall, wallToIso, wallClock } from '../../lib/design.ts';

export type Schedule = { later: boolean; date: string; time: string };

export const defaultSchedule = (now = Date.now()): Schedule =>
  ({ later: false, date: wallClock(now + 86_400_000).date, time: '09:00' });

/** `at` is `null` for "now"; `problem` says why a chosen moment cannot be used. */
export function resolveSchedule(s: Schedule, now = Date.now()): { at: string | null; problem: string | null } {
  if (!s.later) return { at: null, problem: null };
  const at = wallToIso(s.date, s.time);
  if (at === null) return { at: null, problem: he.schedule.missing };
  if (Date.parse(at) <= now) return { at: null, problem: he.schedule.past };
  if (Date.parse(at) > now + 365 * 86_400_000) return { at: null, problem: he.schedule.tooFar };
  return { at, problem: null };
}

export function SchedulePicker({ value, onChange, restUntil }: { value: Schedule; onChange: (s: Schedule) => void; restUntil: string | null }) {
  const name = useId();
  const { at, problem } = resolveSchedule(value);
  return (
    <fieldset className="schedule">
      <legend>{he.schedule.legend}</legend>
      {[false, true].map((later) => (
        <label key={String(later)} className="audience__opt">
          <input type="radio" name={name} checked={value.later === later} onChange={() => onChange({ ...value, later })} />
          <span>{later ? he.schedule.later : he.schedule.now}</span>
        </label>
      ))}
      {value.later ? (
        <div className="schedule__when">
          <label className="field"><span className="field__label">{he.schedule.date}</span>
            <input type="date" className="input" value={value.date} min={wallClock(Date.now()).date} onChange={(e) => onChange({ ...value, date: e.currentTarget.value })} />
          </label>
          <label className="field"><span className="field__label">{he.schedule.time}</span>
            <input type="time" className="input" value={value.time} onChange={(e) => onChange({ ...value, time: e.currentTarget.value })} />
          </label>
          <p className="footnote schedule__zone">{he.schedule.zone(clockOf(businessZone()))}</p>
          {problem ? <p className="field__error" role="alert">{problem}</p>
            : at ? <p className="schedule__summary" role="status">{he.schedule.summary(formatWall(at))}</p> : null}
          <p className="footnote">{he.schedule.restLater}</p>
        </div>
      ) : restUntil ? <p className="schedule__rest" role="status">{he.schedule.restNow(formatWall(restUntil))}</p> : null}
    </fieldset>
  );
}
