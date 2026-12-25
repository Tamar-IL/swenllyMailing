/** English twin of `heReports.ts`. */
const mailings = (n: number): string => (n === 1 ? '1 campaign' : `${n} campaigns`);

export const page = {
  title: 'Reports', loadFailed: 'We couldn’t load the reports.', retry: 'Try again', updating: 'Loading the period…',
  rangeLabel: 'Period', ranges: { 7: '7 days', 30: '30 days', 90: '90 days', year: 'This year', custom: 'Other dates' } as Record<string, string>,
  from: 'From', to: 'To', show: 'Show',
  period: (from: string, to: string): string => (from === to ? from : `${from} to ${to}`),
  compared: (from: string, to: string): string => `compared with ${from === to ? from : `${from} to ${to}`}`,
  download: 'Download for Excel', downloadOf: (what: string): string => `Download for Excel: ${what}`,
} as const;

export const errors: Record<string, string> = {
  range_invalid: 'Choose two dates.', range_order: 'The first date must be before the second.', range_future: 'You can choose dates up to today.', range_too_long: 'You can choose up to one year.',
};

export const measured = {
  title: 'What you won’t find here',
  body: 'We don’t measure who opened a campaign or clicked a link. Filtered email blocks the measurement, and the number would mislead. Replies aren’t counted either: they go straight to your own inbox.',
} as const;

export const sent = {
  title: 'Campaigns in this period', none: 'No campaigns were sent in this period.',
  count: (n: number): string => (n === 1 ? '1 campaign sent' : `${n} campaigns sent`),
  messages: 'emails sent', delivered: 'Delivered', bounced: 'Bounced', complained: 'Marked as spam', unsubscribed: 'Removed', requests: 'Asked for a file',
  help: {
    delivered: 'The recipient’s server confirmed receipt', bounced: 'The address did not accept the email', complained: 'The recipient marked it as spam', unsubscribed: 'Removed from the list within a week of the email, including anyone who marked it as spam', requests: 'Asked for a file within a week of the email',
  } as Record<string, string>,
  before: 'In the previous period', same: (was: string): string => `Same as the previous period (${was})`, up: (was: string): string => `Up from ${was}`, down: (was: string): string => `Down from ${was}`, noBefore: 'Nothing was sent in the previous period',
  waiting: (n: string): string => `No delivery confirmation yet for ${n} ${Number(n) === 1 ? 'email' : 'emails'}.`,
  notCompared: 'This period has more campaigns than can be added up together, so there is no comparison.',
  capped: (shown: number, total: number): string => `Showing the latest ${shown} of ${total} campaigns. To see the rest, choose a shorter period.`,
  tiny: 'under 0.1%',
} as const;

export const best = {
  title: 'What stood out', requested: 'Most file requests after', left: 'Most removals after', bounced: 'Most bounced addresses after',
  requestedOf: (share: string): string => `${share} of recipients asked for a file`, leftOf: (share: string): string => `${share} of recipients were removed`, bouncedOf: (share: string): string => `${share} of addresses bounced`,
  quiet: (n: number, of: number): string => (n === of ? `Nobody was removed after any of the ${of} campaigns.` : `Nobody was removed after ${mailings(n)} out of ${of}.`),
  nothing: 'No campaign stood out, good or bad.', few: (min: number): string => `Comparing needs at least two campaigns sent to ${min} people or more.`,
  how: 'The comparison is by share of recipients, not by count.',
} as const;

export const growth = {
  title: 'Your list', active: 'active subscribers today', joined: 'Joined', left: 'Removed', bounced: 'Bounced', net: 'Net change',
  none: 'The list didn’t change in this period.', chart: 'Joins and removals over the period. Use the arrow keys to move between columns.', hint: 'Time runs from left to right.',
  readout: (when: string, joined: string, left: string): string => `${when}: ${joined} joined · ${left} removed`,
  table: 'The numbers in a table', when: { day: 'Day', week: 'Week', month: 'Month' } as Record<string, string>, downloadWhat: 'the list by day',
  before: (was: string): string => `previous period ${was}`,
} as const;

export const list = {
  title: 'Campaign by campaign', col: { subject: 'Subject', date: 'Sent on', sent: 'Sent' }, more: (n: number): string => `Show ${n} more`,
  note: 'Removals and file requests are counted within a week of the email. Someone removed after two campaigns is listed beside both, but counted once in the totals above.',
} as const;

export const groups = {
  archived: '(archived)',
  title: 'By group', none: 'No groups yet.', col: { name: 'Group', active: 'Active today', mailings: 'Campaigns to group' },
  note: 'Based on who is in the group today.', capped: (shown: number, total: number): string => `Showing the ${shown} largest of ${total} groups. The download includes all of them.`,
} as const;

export const automations = {
    unnamed: 'Email being edited',
  title: 'Automated emails', none: 'No automated emails have been sent yet.', note: 'Automated emails go out all the time, so these numbers are since each was switched on, not just for the period.',
  step: (name: string, n: number): string => `${name}, email ${n}`,
} as const;

export const months = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'] as const;
