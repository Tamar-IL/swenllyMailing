/** English twin of `heSending.ts`. */
import { formatNumber } from '../lib/format.ts';

const daysText = (n: number): string => (n === 1 ? '1 day' : `${formatNumber(n)} days`);
const messages = (n: number): string => (n === 1 ? '1 email' : `${formatNumber(n)} emails`);

export function headline(o: { total: number; sent: number; delivered: number; queued: number; cancelled: boolean }): string {
  const { total, sent, delivered, queued } = o;
  const n = formatNumber;
  const confirmed = delivered === 0 ? 'No delivery confirmation yet.' : delivered >= sent ? 'All were delivered.' : `${n(delivered)} delivered; no confirmation yet for the rest.`;
  if (o.cancelled) return sent === 0 ? 'Sending was cancelled before any email left.' : `Sending was cancelled. ${n(sent)} of ${n(total)} left. ${confirmed}`;
  if (queued > 0 && sent === 0) return `No email has left yet. ${messages(queued)} waiting to be sent.`;
  if (queued > 0) return `${n(sent)} of ${n(total)} have left, and ${n(queued)} are waiting. ${confirmed}`;
  if (sent === 0) return 'No email left.';
  if (delivered >= total) return total === 1 ? 'The campaign was sent to 1 subscriber, who received it.' : `The campaign was sent to ${n(total)} subscribers, and all of them received it.`;
  return `${sent === total ? `The campaign was sent to ${n(total)} ${total === 1 ? 'subscriber' : 'subscribers'}.` : `The campaign was sent to ${n(sent)} of ${n(total)}.`} ${confirmed}`;
}

export const noFailuresSoFar = 'No email has failed so far.';

export function takesDays(e: { people: number; days: number; dailyLimit: number; today: number; ahead: number; finish: string }): string[] {
  return [
    `Sending to ${formatNumber(e.people)} recipients will take about ${daysText(e.days)}, finishing around ${e.finish}.`,
    `The sending limit is ${formatNumber(e.dailyLimit)} a day. ${e.today > 0 ? `${formatNumber(e.today)} go out today and the rest on the following days.` : 'No more emails will go out today.'}`,
    ...(e.ahead > 0 ? [`${formatNumber(e.ahead)} recipients from other campaigns are waiting ahead of them.`] : []),
  ];
}
export const dailyLimit = (n: number): string => `Sending limit: up to ${messages(n)} a day.`;
export const fullList = (days: number): string => `A campaign to the whole list, even at its largest size, goes out within ${daysText(days)} at most (when no other campaigns are waiting).`;
export const cannotSend = 'The daily sending limit is zero, so there is no telling when the email will go out. Contact us.';

export const usage = (used: number, limit: number): string => `${formatNumber(used)} of the ${formatNumber(limit)} emails allowed per day were sent today.`;
export const waitingMail = (n: number): string => `${messages(n)} with confirmations and notices to you ${n === 1 ? 'is' : 'are'} waiting, and will go out before campaigns.`;

export const waiting: Record<string, string> = {
  'subscribe.requested': '{who} asked to join. The confirmation request is waiting to be sent.',
  'subscribe.confirmed': '{who} confirmed and joined the list. The welcome email is waiting to be sent.',
  unsubscribe: '{who} asked to be removed. We removed them at once; the removal confirmation is waiting to be sent.',
  'file.confirm_sent': 'An address we don’t know asked for “{fileName}”. The confirmation request is waiting to be sent.',
  'subscribe.clarification_sent': 'We couldn’t understand {who}’s reply. The clarification is waiting to be sent.',
  confirmation_sent: 'The confirmation request to {who} is waiting to be sent',
  welcome_sent: 'The welcome email is waiting to be sent',
};
export const failed: Record<string, string> = {
  'subscribe.requested': '{who} asked to join. We couldn’t send them the confirmation request.',
  'subscribe.confirmed': '{who} confirmed and joined the list. We couldn’t send the welcome email.',
  unsubscribe: '{who} asked to be removed. We removed them at once; we couldn’t send a confirmation.',
  'file.confirm_sent': 'An address we don’t know asked for “{fileName}”. We couldn’t send the confirmation request.',
  'subscribe.clarification_sent': 'We couldn’t understand {who}’s reply. We couldn’t send a clarification.',
  confirmation_sent: 'We couldn’t send the confirmation request to {who}',
  welcome_sent: 'We couldn’t send the welcome email',
};

export const stalled = {
  title: 'The import failed',
  body: 'Something stopped on our side partway, not because of your file. What was already read is saved.',
  again: 'Try again',
  failedAgain: 'It couldn’t start this time either. Try again in a few minutes.',
} as const;
export const waitingOnLimit = 'Waiting for the sending limit. We’ll try again by ourselves.';
