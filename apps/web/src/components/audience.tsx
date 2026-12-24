/**
 * apps/web/src/components/audience.tsx — "למי לשלוח?" (doc 21 §8.5, visual 23 §7.7).
 *
 * With no choosable group the owner sees exactly the line they always saw, and nothing new. With
 * one, the audience is a required choice and NEITHER radio is pre-checked (unless the draft was
 * started from a group's page): "send to everyone" is a mistake with real cost once groups exist,
 * so it is one deliberate click and never a default. The server enforces the same rule
 * (`audience_unchosen`), so an old tab cannot mean "everyone" by omission.
 */
import { useId } from 'react';
import { UserText } from '../lib/bidi.tsx';
import { InfoStrip } from './status.tsx';
import { main as he } from '../i18n/index.ts';
import { formatNumber } from '../lib/format.ts';
import { audienceComplete } from '../lib/ft2.ts';
import type { AudienceChoice, GroupView } from '../lib/api.ts';

/** Groups the owner can send to: saved by the owner and not archived. */
export const choosableGroups = (groups: GroupView[]): GroupView[] =>
  groups.filter((g) => g.ownerSaved && g.archivedAt === null);

export function AudiencePicker({
  groups, value, onChange, activeTotal, disabled = false, groupProblem = null,
}: {
  groups: GroupView[];
  value: AudienceChoice;
  onChange: (next: AudienceChoice) => void;
  /** Active subscribers on the whole list: the count beside "all". */
  activeTotal: number;
  disabled?: boolean;
  /** `'gone'`: the chosen group no longer exists; `'unusable'`: archived/unsaved. */
  groupProblem?: 'gone' | 'unusable' | null;
}) {
  const name = useId();
  const choosable = choosableGroups(groups);
  const selected = choosable.find((g) => g.id === value.groupId) ?? null;

  return (
    <fieldset className="audience" disabled={disabled}>
      <legend className="audience__legend">{he.audience.legend}</legend>
      <label className="audience__opt">
        <input
          type="radio" name={name} checked={value.kind === 'all'}
          onChange={() => onChange({ kind: 'all', groupId: null })}
        />
        <span>{he.audience.all}</span>
        <span className="audience__count num">{formatNumber(activeTotal)}</span>
      </label>
      <label className="audience__opt">
        <input
          type="radio" name={name} checked={value.kind === 'group'}
          onChange={() => onChange({ kind: 'group', groupId: value.groupId })}
        />
        <span>{he.audience.group}</span>
        <select
          className="input" aria-label={he.audience.selectLabel}
          value={value.kind === 'group' ? (value.groupId ?? '') : ''}
          onChange={(e) => {
            const id = e.currentTarget.value;
            // Choosing a group in the select checks its radio.
            onChange({ kind: 'group', groupId: id === '' ? null : id });
          }}
        >
          <option value="">{he.audience.selectPlaceholder}</option>
          {choosable.map((g) => (
            <option key={g.id} value={g.id} disabled={g.active === 0}>
              {he.interpolate(g.active === 0 ? he.audience.optionEmpty : he.audience.option, { name: `⁨${g.name}⁩`, active: formatNumber(g.active) }).join('')}
            </option>
          ))}
        </select>
      </label>
      {!audienceComplete(value) ? <p className="audience__help">{he.audience.help}</p> : null}
      {value.kind === 'group' && selected && selected.active === 0
        ? <InfoStrip tone="warn"><p role="alert">{he.audience.zeroActive}</p></InfoStrip> : null}
      {groupProblem === 'gone' ? <InfoStrip tone="warn"><p role="alert">{he.audience.groupGone}</p></InfoStrip> : null}
      {groupProblem === 'unusable' ? <InfoStrip tone="warn"><p role="alert">{he.audience.refusal['audience_group_unusable']}</p></InfoStrip> : null}
    </fieldset>
  );
}

/** With no group to choose from, "nothing chosen" goes to everyone: the send gate's own rule (`compose.ts`), said out loud. */
export const whoGets = (a: { kind: 'all' | 'group' | null; choiceRequired: boolean; groupGone?: boolean }): 'all' | 'group' | null =>
  a.kind ?? (a.choiceRequired || a.groupGone ? null : 'all');

/** The recipients fact in the send modal: `קבוצת "{name}" — 80 נרשמים פעילים`. */
export function RecipientsFact({
  kind, groupName, sendable,
}: { kind: 'all' | 'group' | null; groupName: string | null; sendable: number }) {
  if (kind === null) return <>{he.sendModal.recipientsNone}</>;
  if (kind === 'all') return <>{he.interpolate(he.sendModal.recipientsAll, { n: formatNumber(sendable) }).join('')}</>;
  return (
    <>
      {he.interpolate(he.sendModal.recipientsGroup, { name: <UserText key="g" value={groupName} />, n: formatNumber(sendable) })
        .map((part, i) => <span key={i}>{part as React.ReactNode}</span>)}
    </>
  );
}
