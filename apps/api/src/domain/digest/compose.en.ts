/** The English of `compose.ts`, for an owner whose saved screen language is English. Same numbers, same order, same omissions. */
import { wrap72 } from '../mail/templates.ts';
import type { DigestContent, DigestInput } from './compose.ts';

const n = (count: number, one: string, many: string): string => (count === 1 ? `1 ${one}` : `${count} ${many}`);

export function composeDigestEn(input: DigestInput): DigestContent {
  const lines: string[] = [`What happened in the last 24 hours (up to ${input.windowEndDate} at ${input.windowEndTime}):`, ''];
  lines.push(`${input.newlyActive === 0 ? 'No new subscribers joined today' : `${n(input.newlyActive, 'new subscriber', 'new subscribers')} joined`}. Active subscribers now: ${input.activeTotal}.`);
  lines.push(input.pendingTotal === 0 ? 'Nobody is waiting to confirm right now.'
    : `Waiting to confirm: ${input.pendingTotal}. No campaigns go to them until they confirm.`);

  const events: string[] = [];
  if (input.newlyUnsubscribed > 0) events.push(`${n(input.newlyUnsubscribed, 'subscriber', 'subscribers')} left the list.`);
  if (input.newlyBounced > 0) events.push(`${n(input.newlyBounced, 'address', 'addresses')} bounced and ${input.newlyBounced === 1 ? 'was' : 'were'} removed from the list automatically.`);
  for (const b of input.broadcasts) {
    const parts = [`${b.delivered} of ${b.total} delivered`];
    if (b.bounced > 0) parts.push(`${b.bounced} bounced`);
    if (b.complained > 0) parts.push(`${b.complained} marked as spam`);
    events.push(`The campaign "${b.subject}" was sent: ${parts.join(', ')}.`);
  }
  if (input.filesRequested > 0) {
    const base = `${n(input.filesRequested, 'file request', 'file requests')} came in`;
    events.push(input.filesPendingConfirmation === 0 ? `${base}, all handled.`
      : `${base}: ${input.filesRequested - input.filesPendingConfirmation} handled, ${input.filesPendingConfirmation} waiting for the requester to confirm.`);
  }
  if (input.quarantined > 0) {
    events.push(`${n(input.quarantined, 'message was', 'messages were')} blocked: we could not verify the sender’s address. Nothing was done because of ${input.quarantined === 1 ? 'it' : 'them'}.`);
  }
  if (input.rateLimited > 0) events.push(`${n(input.rateLimited, 'address was', 'addresses were')} blocked for a while: too many requests in a short time.`);
  if (input.releasedByOperator > 0) events.push(`${n(input.releasedByOperator, 'sign-up was', 'sign-ups were')} released by hand by Swenlly staff (not the usual DMARC check).`);
  if (input.outboundPaused) events.push('Your campaigns are paused for a check, because of a spam mark or returned emails (details in the email we sent then). We will check and resume.');
  if (input.driveDegraded > 0) events.push(`${n(input.driveDegraded, 'file was', 'files were')} sent from Swenlly’s Drive instead of yours, because your connection was paused at the time.`);
  if (input.driveAccountRefusals > 0) events.push(`Your Drive is refusing to share files (${input.driveAccountRefusals}). Check the sharing settings in your Google account.`);
  else if (input.driveRecipientsRefused > 0) events.push(`${n(input.driveRecipientsRefused, 'recipient', 'recipients')} could not be given a file from your Drive (Google refused to share with them).`);

  const quiet = input.newlyActive === 0 && events.length === 0;
  lines.push('', ...(quiet ? ['No new sign-ups, campaigns, file requests or blocked messages in the last 24 hours.'] : events));
  lines.push('', 'The system ran normally all day.', '', `See the details: ${input.homeUrl}`);

  const parts: string[] = [];
  if (input.newlyActive > 0) parts.push(n(input.newlyActive, 'new subscriber', 'new subscribers'));
  if (input.broadcasts.length > 0) parts.push(n(input.broadcasts.length, 'campaign', 'campaigns'));
  return { subjectFragment: parts.join(', ') || 'a quiet day', lines: lines.flatMap((l) => wrap72(l)) };
}
