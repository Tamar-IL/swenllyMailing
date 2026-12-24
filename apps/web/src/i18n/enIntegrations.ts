/** English twin of `heIntegrations.ts`: API keys and webhooks. */
import { formatNumber } from '../lib/format.ts';

export type Scope = 'read' | 'subscribers' | 'drafts';
const times = (n: number): string => (n === 1 ? 'Once' : n === 2 ? 'Twice' : `${formatNumber(n)} times`);

export const nav = { title: 'Integrations', keys: 'API keys', webhooks: 'Webhooks', docs: 'Developer guide' } as const;
export const common = {
  cancel: 'Cancel', save: 'Save', close: 'Close', retry: 'Try again', loadFailed: 'We couldn’t load this screen.', more: 'Show more',
  ownerOnly: 'Only the account owner can connect other systems.', ownerOnlyBody: 'If you need a connection like this, ask them.',
  generic: 'Something went wrong. Try again.',
} as const;
export const settingsLink = {
  title: 'Connect other systems', body: 'A shop, business software or a form on your site can add people to your list and receive updates.', go: 'Go to integrations',
} as const;

export const keys = {
  lead: 'A key lets another system, such as your shop or business software, work with your account. The system can prepare, and only you send: no key can send a campaign, schedule it, or bring back someone who was removed.',
  create: 'New key', emptyTitle: 'No keys yet', emptyBody: 'Create a key and give it to whoever connects your system. If you have no other system, you don’t need one.',
  listTitle: 'Active keys', endedTitle: 'Keys that no longer work', endedShow: (n: number): string => (n === 1 ? '1 key that no longer works' : `${n} keys that no longer work`), endedHide: 'Hide',
  columns: { name: 'Name', scopes: 'What it may do', used: 'Last used', expires: 'Valid until', state: 'Status' },
  state: { active: 'Active', expired: 'Expired', revoked: 'Revoked', owner_gone: 'Inactive' } as Record<string, string>,
  stateHelp: { owner_gone: 'The person who created this key is no longer an account owner.' } as Record<string, string>,
  neverUsed: 'Not used yet', noExpiry: 'No limit',
  made: (who: string | null, date: string): string => (who ? `Created ${date} by ${who}` : `Created ${date}`),
  count: (n: number, max: number): string => `${n} of ${max} keys.`,
  full: (max: number): string => `You have ${max} keys, the maximum. To create a new one, revoke one you no longer use.`,
  scope: { read: 'Read', subscribers: 'Manage subscribers', drafts: 'Prepare drafts' } as Record<Scope, string>,
  scopeHelp: {
    read: 'See subscribers, groups, fields and campaign results. Every key can read.',
    subscribers: 'Invite people, update details, remove from the list and sort into groups. An invited person joins only after confirming by email.',
    drafts: 'Prepare a campaign as a draft. You review and send it.',
  } as Record<Scope, string>,
  createTitle: 'New key', nameLabel: 'Key name', nameHelp: 'So you remember who you gave it to. For example: the shop.', scopesLegend: 'What the key can do',
  expiryLabel: 'How long it works', expiry: (days: number | null): string => (days === null ? 'Until you revoke it' : days === 365 ? '1 year' : `${days} days`),
  createGo: 'Create key',
  invitesPaused: (why: string): string => `We stopped the invitations sent by your other systems: ${why}. People who already joined stay on your list.`,
  invitesWhy: { few_answers: 'almost nobody confirmed', declines: 'several people answered that they had not asked to join', bounces: 'many of the addresses do not exist', complaints: 'people marked the invitation as spam' } as Record<string, string>, invitesWhyOther: 'it needs your attention',
  invitesCheck: 'Before turning them on again, check where the addresses came from.', invitesResume: 'Turn invitations on again', invitesResumed: 'Invitations are on again.',
  invitesToday: (used: number, room: number): string => `${used} of ${room} confirmation emails for keys and forms were sent today. The number grows as people confirm.`,
  secretTitle: 'Your key is ready', secretBody: 'Copy it now and keep it somewhere safe. The full key is shown only once, and there is no way to see it again.',
  secretLabel: 'The key', secretCopy: 'Copy key', secretCopied: 'Key copied.', secretWarn: 'Anyone who has the key can work with your list. Don’t email it and don’t put it inside a web page.',
  secretDone: 'I saved it, close', secretSure: 'You haven’t copied the key yet. After closing you won’t be able to see it. Press again to close anyway.',
  revoke: 'Revoke key', revokeOf: (name: string): string => `Revoke key ${name}`,
  revokeTitle: (name: string): string => `Revoke the key “${name}”?`,
  revokeBody: 'The system using it will stop working with your account at once. A revoked key can’t be restored, but you can create a new one.', revokeGo: 'Revoke key', revokeCancel: 'Keep it',
  revoked: (name: string): string => `The key “${name}” was revoked.`,
} as const;

export const hooks = {
  lead: 'When something happens on your list, we send a message straight to your system’s address. That way your software knows who joined and who asked to be removed, without checking all the time.',
  create: 'New address', emptyTitle: 'No addresses yet', emptyBody: 'Get the address from whoever maintains your system.',
  urlLabel: 'The address on your system', urlHelp: 'Starts with https.', eventsLegend: 'What to report',
  event: {
    'subscriber.joined': 'Someone joined the list', 'subscriber.unsubscribed': 'Someone was removed from the list', 'subscriber.bounced': 'An address stopped working',
    'subscriber.complained': 'Someone marked a campaign as spam', 'mailing.finished': 'A campaign finished sending',
  } as Record<string, string>,
  eventShort: {
    'subscriber.joined': 'Joined', 'subscriber.unsubscribed': 'Removed', 'subscriber.bounced': 'Bounced', 'subscriber.complained': 'Spam complaint', 'mailing.finished': 'Campaign finished',
  } as Record<string, string>,
  status: { active: 'Active', failing: 'Not answering', paused: 'Paused' } as Record<string, string>,
  eventsRow: 'Reports', lastOk: 'Last update delivered', lastFail: 'Last failed attempt', never: 'None yet',
  pausedByOwner: 'You paused this address. What happens meanwhile is not kept and will not be sent.',
  pausedByFailures: 'The address didn’t answer several times in a row, so we stopped sending to it. Check your system, send a test, then turn it on again. What happens meanwhile is not kept and will not be sent.',
  failingNote: 'The last attempt failed. We will retry by ourselves, and after several failures in a row we’ll pause the address and email you.',
  previousSecret: (when: string): string => `The previous secret still works until ${when}.`,
  test: 'Send a test', testSent: 'The test is on its way. The result will appear in the log.', edit: 'Edit', pause: 'Pause', resume: 'Turn on', secret: 'New secret', remove: 'Delete',
  of: (action: string, host: string): string => `${action}: ${host}`,
  paused: 'Address paused.', resumed: 'Address is active.', saved: 'Changes saved.', removed: 'Address deleted.',
  createTitle: 'New address', editTitle: 'Edit address', createGo: 'Add',
  secretTitle: 'The address’s secret', secretBody: 'Your system uses it to know the message really is from us. Copy it now: it is shown only once.',
  secretLabel: 'The secret', secretCopy: 'Copy secret', secretCopied: 'Secret copied.', secretDone: 'I saved it, close',
  secretSure: 'You haven’t copied the secret yet. After closing you won’t be able to see it. Press again to close anyway.',
  rotateTitle: 'Create a new secret?', rotateBody: 'The previous secret keeps working for another 24 hours, to give you time to update your system.', rotateGo: 'Create new secret',
  removeTitle: 'Delete this address?', removeBody: 'We will send it no more updates, and its log will be deleted.', removeGo: 'Delete',
  count: (n: number, max: number): string => `${n} of ${max} addresses.`, full: (max: number): string => `You have ${max} addresses, the maximum.`,
  log: 'Delivery log', logHide: 'Hide log', logEmpty: 'Nothing has been sent to this address yet.', logNote: 'The log is kept for 30 days and holds no personal details.',
  logRefresh: 'Refresh', logColumns: { event: 'Update', at: 'When', result: 'Result', tries: 'Attempts' }, testMark: 'Test',
  result: { delivered: 'Delivered', pending: 'On the way', failed: 'Not delivered', skipped: 'Not sent' } as Record<string, string>,
  tries: (n: number): string => (n === 0 ? 'None yet' : times(n)), nextTry: (when: string): string => `Next try ${when}`,
  reason: {
    address_not_allowed: 'The address leads somewhere not open to the internet', dns_failed: 'We couldn’t find the address', connection_failed: 'We couldn’t connect', tls_failed: 'The site’s security certificate is not valid',
    timeout: 'No answer in time', redirect: 'The address redirects elsewhere', http_error: 'The system answered with an error', secret_unreadable: 'A new secret is needed',
    endpoint_paused: 'The address was paused', account_inactive: 'The account is not active', subject_gone: 'The person or campaign was already deleted',
  } as Record<string, string>,
  httpStatus: (n: number): string => `The system answered with error ${n}`,
} as const;

export const errors: Record<string, string> = {
  name_required: 'Give the key a name.', name_too_long: 'The name is too long.', name_invalid: 'The name has a character that can’t be saved.', scopes_invalid: 'Choose at least one thing the key can do.',
  expiry_invalid: 'Choose how long the key works.', key_limit: 'You’ve reached the maximum number of keys.', owner_only: 'Only the account owner can do this.', not_found: 'This no longer exists. Reload the screen.',
  url_invalid: 'The address is not valid.', url_not_https: 'The address must start with https.', url_port: 'Only port 443 or 8443 can be used.', url_credentials: 'Remove the username and password from the address.',
  url_private: 'This is a private address. It needs to be open to the internet.', url_too_long: 'The address is too long.', url_taken: 'This address is already in the list.',
  events_invalid: 'Choose at least one update.', endpoint_limit: 'You’ve reached the maximum number of addresses.', test_limit: 'You’ve sent many tests. Try again in an hour.',
};
