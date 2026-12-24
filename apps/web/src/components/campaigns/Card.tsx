/**
 * apps/web/src/components/campaigns/Card.tsx — one mailing in the list: its picture, what it is called, who it is for, when,
 * and then what matters in its state: the steps of a draft, the time or the pause of one on its way out, the honest numbers of
 * one that went. There is no opens number, because there is no honest one.
 */
import { useIsOwner } from '../../lib/hooks.tsx';
import { sending as hs } from '../../i18n/index.ts';
import { Link } from 'react-router-dom';
import { UserText } from '../../lib/bidi.tsx';
import { Button } from '../primitives.tsx';
import { PacedProgress } from '../narration.tsx';
import { CampaignSteps } from './Steps.tsx';
import { RowMenu, type MenuItem } from './RowMenu.tsx';
import { Thumbnail } from './Thumbnail.tsx';
import { campaigns as hc } from '../../i18n/index.ts';
import { firstHour } from '../../i18n/index.ts';
import { main as he } from '../../i18n/index.ts';
import { bareSubject, rowName, type CampaignRow } from '../../lib/campaigns.ts';
import { pauseView } from '../../lib/ft2.ts';
import { formatDateTime, formatNumber, formatRelative, isLeaving } from '../../lib/format.ts';

export const draftHref = (id: string, step?: string): string => `/broadcasts/new?draft=${id}${step ? `&step=${step}` : ''}`;
export const hrefOf = (row: CampaignRow): string => (row.status === 'draft' ? draftHref(row.id) : `/broadcasts/${row.id}`);

export function audienceName(row: CampaignRow): string {
  const { audience: a } = row;
  if (a.kind === 'group') return a.groupName ?? hc.list.groupGone;
  if (a.kind === 'all') return hc.toolbar.everyone;
  if (a.groupGone) return hc.list.groupGone;
  return row.steps?.audience.missing === 'unchosen' ? hc.toolbar.unchosen : hc.toolbar.everyone;
}

function whenOf(row: CampaignRow, now: Date): { text: string; at: string } {
  if (row.status === 'draft') return { text: hc.list.edited(formatRelative(row.editedAt, now)), at: row.editedAt };
  if (row.archivedAt) return { text: hc.list.archivedAt(formatDateTime(row.archivedAt)), at: row.archivedAt };
  if (row.status === 'cancelled' && !row.startedAt) { const at = row.cancelledAt ?? row.createdAt; return { text: hc.list.cancelledAt(formatDateTime(at)), at }; }
  if (row.status === 'scheduled' && row.scheduledAt) return { text: hc.list.scheduledFor(formatDateTime(row.scheduledAt)), at: row.scheduledAt };
  // Paused before its first message: the time it had is a plan that did not happen, never "sent".
  if (row.tab === 'outbox' && !row.startedAt) { const at = row.scheduledAt ?? row.createdAt; return { text: hc.list.plannedFor(formatDateTime(at)), at }; }
  const at = row.startedAt ?? row.scheduledAt ?? row.createdAt;
  return { text: row.tab === 'outbox' && row.startedAt ? hc.list.startedAt(formatDateTime(at)) : hc.list.sentAt(formatDateTime(at)), at };
}

export type CardProps = {
  row: CampaignRow; folderName: string | null; now: Date; menu: MenuItem[];
  /** `null`: this person cannot act on mailings, so there is nothing to tick. */
  ticked: boolean | null; onTick: (on: boolean) => void;
  onPreview: () => void; onCancel: () => void;
};

export function CampaignCard({ row, folderName, now, menu, ticked, onTick, onPreview, onCancel }: CardProps) {
  const name = rowName(row, hc.list.noSubject);
  const when = whenOf(row, now);
  const pause = row.status === 'paused' ? pauseView(row) : null;
  const r = row.results;
  const owner = useIsOwner();
  const cancellable = owner && row.tab === 'outbox';
  return (
    <li className={`campaign${ticked ? ' is-ticked' : ''}${pause ? ' campaign--paused' : ''}`}>
      {ticked === null ? null : (
        <span className="campaign__tick"><input type="checkbox" checked={ticked} aria-label={hc.list.select(name)} onChange={(e) => onTick(e.currentTarget.checked)} /></span>
      )}
      <Thumbnail row={row} name={name} onOpen={onPreview} />
      <div className="campaign__main">
        <h2 className="campaign__name">
          <Link to={hrefOf(row)}><UserText value={name} /></Link>
          {row.status === 'draft' || row.status === 'sent' ? null : <span className={`bstatus bstatus--${row.status} campaign__status`}>{he.broadcasts.statuses[isLeaving(row.status, row.scheduledAt, now) ? 'leaving' : row.status] ?? row.status}</span>}
          {row.aiAssisted === true && row.status === 'draft' ? <span className="chip-neutral">{he.broadcasts.assistantChip}</span> : null}
          {row.underReview && row.status === 'draft' ? <span className="chip-neutral chip-neutral--warn">{hc.list.underReview}</span> : null}
          {row.readyAt && row.status === 'draft' ? <span className="chip-neutral chip-neutral--warn">{firstHour.handover.chip}</span> : null}
          {row.returnedAt && row.status === 'draft' ? <span className="chip-neutral">{firstHour.handover.chipReturned}</span> : null}
        </h2>
        {row.internalName !== null && bareSubject(row) !== '' ? <p className="campaign__subject" dir="auto">{hc.list.subject(bareSubject(row))}</p> : null}
        <p className="campaign__meta">
          <span>{hc.list.to(audienceName(row))}</span>
          <time dateTime={when.at} title={formatDateTime(when.at)}>{when.text}</time>
          {folderName !== null ? <span>{hc.list.inFolder(folderName)}</span> : null}
        </p>

        {row.steps ? <CampaignSteps compact steps={row.steps} hrefOf={(key) => draftHref(row.id, key)} /> : null}
        {row.heldUntil ? <p className="campaign__note">{hc.list.held(formatDateTime(row.heldUntil))}</p> : null}
        {row.status === 'sending' ? (
          <>
            <PacedProgress sent={row.paced.sent} total={row.paced.total} estimatedCompletionAt={row.paced.estimatedCompletionAt} />
            {row.paced.waitingOnLimit && !row.heldUntil ? <p className="campaign__note">{hs.waitingOnLimit}</p> : null}
            {row.paced.nextWindowAt && !row.heldUntil ? <p className="campaign__note">{hc.list.nextWindow(formatDateTime(row.paced.nextWindowAt))}</p> : null}
          </>
        ) : null}
        {pause ? (
          <div className="campaign__pause">
            <p><strong>{pause.label}</strong></p>
            <p>{he.pausedBroadcast.sentLine(pause.received)}</p>
            {!owner ? null : pause.resumable
              ? <Link to={draftHref(row.id)} className="btn btn--primary btn--sm">{pause.continuesSameList ? he.pausedBroadcast.continueRemaining(pause.remaining) : he.pausedBroadcast.reviewAgain}</Link>
              : <p>{pause.continuesSameList ? he.pausedBroadcast.ownerInactiveWaiting(pause.remaining) : he.pausedBroadcast.notResumable(pause.received)}</p>}
          </div>
        ) : null}
        {r && row.tab !== 'outbox' ? (
          <dl className="campaign__numbers" aria-label={hc.numbers.label(name)}>
            {([['sent', r.sent], ['bounced', r.bounced], ['unsubscribed', r.unsubscribed], ['complained', r.complained], ['fileRequests', r.fileRequests]] as const)
              // Files are not part of every mailing: their number is there only when there is one.
              .filter(([k, n]) => k !== 'fileRequests' || n > 0)
              .map(([k, n]) => <div key={k}><dt>{hc.numbers[k]}</dt><dd className="num">{formatNumber(n)}</dd></div>)}
          </dl>
        ) : null}
      </div>
      <div className="campaign__actions">
        {row.status === 'draft' ? <Link to={hrefOf(row)} className="btn btn--secondary btn--sm" aria-label={hc.menu.of(hc.menu.edit, name)}>{hc.menu.edit}</Link> : null}
        {cancellable ? <Button variant="destructive" size="sm" aria-label={hc.menu.of(hc.menu.cancel, name)} onClick={onCancel}>{hc.menu.cancel}</Button> : null}
        <RowMenu label={hc.menu.open(name)} items={menu} />
      </div>
    </li>
  );
}
