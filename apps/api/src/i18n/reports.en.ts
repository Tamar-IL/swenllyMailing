/** apps/api/src/i18n/reports.en.ts — the English twin of reports.he.ts. */
import type { REPORT_CSV_HE } from './reports.he.ts';

export const REPORT_CSV_EN: { readonly [part in keyof typeof REPORT_CSV_HE]: readonly string[] } = {
  mailings: ['Subject', 'Date', 'Sent', 'Delivered', 'Bounced', 'Complaints', 'Unsubscribed within a week', 'Asked for a file within a week'],
  growth: ['Date', 'Joined', 'Unsubscribed', 'Bounced addresses'],
  groups: ['Group', 'Active today', 'Joined the list', 'Unsubscribed', 'Bounced addresses', 'Campaigns to the group'],
};
