/** apps/api/src/i18n/people.en.ts — the column names and values of the downloaded subscribers file, the English twin of EXPORT_HE. */
import type { EXPORT_HE } from './people.he.ts';

export const EXPORT_EN: typeof EXPORT_HE = {
  header: { email: 'Email', name: 'Name', status: 'Status', source: 'Source', joined: 'Joined', left: 'Left', groups: 'Groups' },
  status: { ACTIVE: 'Active', PENDING: 'Waiting for confirmation', UNSUBSCRIBED: 'Unsubscribed', BOUNCED: 'Bad address' },
  source: { import: 'Import', inbound_email: 'Joined by email', dashboard: 'Added by hand', web_form: 'Sign-up form', self_test: 'Test' },
};
