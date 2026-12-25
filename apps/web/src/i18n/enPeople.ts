/** English twin of `hePeople.ts`. Dates are typed day.month.year, which is what the server reads. */
import { formatNumber as num } from '../lib/format.ts';
import type { BulkAction, BulkEffect, FieldKind, HistoryKey } from './hePeople.ts';
export type { BulkAction, BulkEffect, FieldKind, HistoryKey } from './hePeople.ts';

const count = (n: number, one: string, two: string, many: (n: string) => string): string => (n === 1 ? one : n === 2 ? two : many(num(n)));
const people = (n: number): string => count(n, '1 subscriber', '2 subscribers', (x) => `${x} subscribers`);
const days = (n: number): string => count(n, '1 day', '2 days', (x) => `${x} days`);

export const nav = {
  all: 'All subscribers', smart: 'Smart groups', groups: 'Groups', fields: 'Fields', history: 'History', cleanup: 'List cleanup',
};

export const list = {
  searchLabel: 'Search by name or address',
  searchPlaceholder: 'A name, or an address you copied',
  search: 'Search',
  sortLabel: 'Sort',
  sorts: { newest: 'Newest first', oldest: 'Oldest first', name: 'By name', email: 'By address', last_sent: 'By last send' } as Record<string, string>,
  groupFilter: 'Group', anyGroup: 'All groups', noGroupPrefix: (name: string) => `Not in group: ${name}`,
  fieldFilter: 'Field', anyField: 'No field filter',
  filtersOpen: 'Filter', filtersClose: 'Close filters', filtersOn: (n: number) => count(n, '1 filter on', '2 filters on', (x) => `${x} filters on`),
  clearAll: 'Clear filters',
  silentChip: (n: number) => `No sign of life for ${days(n)}`,
  remove: (what: string) => `Remove filter: ${what}`,
  columns: 'Columns', columnsTitle: 'What to show in the list', columnsHelp: 'The address is always shown. Your choice is saved in this browser.', columnsReset: 'Back to default', done: 'Done',
  column: {
    email: 'Address', name: 'Name', status: 'Status', groups: 'Groups', source: 'How they joined', joined: 'Joined', confirmed: 'Confirmed', last_sent: 'Last send', last_message: 'Last email',
  } as Record<string, string>,
  moreGroups: (n: number) => `+${num(n)} more`,
  showing: (shown: number, total: number) => (shown >= total ? `Showing all ${num(total)}` : `Showing ${num(shown)} of ${num(total)}`),
  loadMore: 'Load more', loadingMore: 'Loading…', moreFailed: 'We couldn’t load more. Try again.',
  updating: 'Updating…',
  emptyFilter: 'No one matches these filters', emptyFilterBody: 'Try another word, or clear the filters.',
  filterBroken: 'This filter is no longer valid. The group or field may have been deleted.',
  yes: 'Yes',
};

export const select = {
  one: (who: string) => `Select ${who}`,
  page: 'Select everyone shown',
  bar: 'Actions on selected',
  chosen: (n: number) => count(n, '1 subscriber selected', '2 subscribers selected', (x) => `${x} subscribers selected`),
  allChosen: (n: number) => count(n, 'The 1 matching subscriber is selected', 'Both matching subscribers are selected', (x) => `All ${x} matching subscribers are selected`),
  allBut: (n: number, out: number) => `${count(n, '1 subscriber selected', '2 subscribers selected', (x) => `${x} subscribers selected`)}: everyone who matches, except ${count(out, '1 you unticked', '2 you unticked', (x) => `${x} you unticked`)}`,
  chooseAll: (n: number) => `Select all ${num(n)} that match`,
  clear: 'Clear selection',
  addToGroup: 'Add to group', removeFromGroup: 'Remove from group', export: 'Export to file', unsubscribe: 'Unsubscribe',
  exported: 'The file was downloaded.', exportFailed: 'We couldn’t prepare the file. Try again.',
  tooManyOut: (max: number) => `You can untick up to ${num(max)} by hand. To leave out more, filter the list.`,
  tooMany: (max: number) => `You can select up to ${num(max)} by hand. To select more, filter and choose everyone who matches.`,
};

export const bulk = {
  title: { add_to_group: 'Add to group', remove_from_group: 'Remove from group', unsubscribe: 'Unsubscribe' } as Record<BulkAction, string>,
  whichGroup: 'Which group?', fromWhichGroup: 'From which group?',
  newGroup: 'New group…', newGroupName: 'New group name', smartNote: 'Smart groups aren’t listed: their members are set by conditions.',
  noGroups: 'No groups yet.',
  next: 'Continue', back: 'Back', cancel: 'Cancel', close: 'Close',
  counting: 'Counting…',
  summary: (a: BulkAction, e: BulkEffect, group: string): string => {
    const rest = e.selected - e.changed;
    switch (a) {
      case 'add_to_group': return `${people(e.changed)} will join “${group}”.${rest > 0 ? ` ${count(rest, '1 is already in it', '2 are already in it', (x) => `${x} are already in it`)}.` : ''}`;
      case 'remove_from_group': return `${people(e.changed)} will leave “${group}”.${rest > 0 ? ` ${count(rest, '1 isn’t in it', '2 aren’t in it', (x) => `${x} aren’t in it`)}.` : ''}`;
      case 'unsubscribe': return `${people(e.changed)} will be removed from the list and get no more campaigns.${rest > 0 ? ` ${count(rest, '1 is already inactive and won’t change', '2 are already inactive and won’t change', (x) => `${x} are already inactive and won’t change`)}.` : ''}`;
    }
  },
  stay: 'They stay subscribers. Only the group changes.',
  joinNote: 'Anyone who hasn’t confirmed yet joins the group and gets campaigns only after confirming.',
  automationNote: 'If an automation starts when someone joins this group, it starts for those who are added.',
  unsubscribeNote: 'They aren’t emailed about it. You can’t bring them back from here: only they can sign up again.',
  nothing: { add_to_group: 'They are all in the group already.', remove_from_group: 'None of them is in the group.', unsubscribe: 'They are all inactive already.' } as Record<BulkAction, string>,
  confirm: (a: BulkAction, n: number): string => (a === 'add_to_group' ? `Add ${people(n)}` : a === 'remove_from_group' ? `Remove ${people(n)}` : `Unsubscribe ${people(n)}`),
  changed: 'The list changed meanwhile. These are the latest numbers: confirm again.',
  takesTime: 'On a large list this takes a few seconds. Keep this window open.',
  partial: (gone: number, left: number): string => `${count(gone, '1 subscriber was removed', '2 subscribers were removed', (x) => `${x} subscribers were removed`)} and ${count(left, '1 is still on the list', '2 are still on the list', (x) => `${x} are still on the list`)}: the action stopped partway.`,
  partialNext: 'You can carry on from here.',
  done: (a: BulkAction, n: number, group: string): string => (a === 'add_to_group' ? `${people(n)} added to “${group}”.`
    : a === 'remove_from_group' ? `${people(n)} removed from “${group}”.` : `${people(n)} unsubscribed.`),
};

const KIND: Record<FieldKind, string> = { text: 'Text', number: 'Number', date: 'Date' };
export const fields = {
  title: 'Fields',
  lead: 'A field is a detail you keep about every subscriber: town, date of birth, customer number. You can filter by it, build a smart group from it, and write it inside an email.',
  create: 'New field', empty: 'No fields of your own yet', emptyBody: 'For example “Town”, to write only to people in one place, or “Birthday”, to send wishes on time.',
  columns: { name: 'Name', kind: 'Type', values: 'Filled in for', token: 'How to write it in an email' },
  kinds: KIND,
  kindHelp: { text: 'Words, up to 200 characters', number: 'For example a quantity or number of children', date: 'For example 3.12.1985 (day.month.year)' } as Record<FieldKind, string>,
  values: (n: number) => (n === 0 ? 'None yet' : people(n)),
  limit: (used: number, max: number) => `${num(used)} of ${num(max)} fields`,
  limitReached: (max: number) => `You’ve reached ${num(max)} fields. Delete one you don’t use to add another.`,
  linkNote: 'A link or email address inside a field is kept with you but not written into emails: someone filling in their details shouldn’t be able to put a link in your email.',
  whereNote: 'Values are filled in on the subscriber’s card, or by importing a file.',
  fallbackSample: 'fallback word',
  copyToken: 'Copy', copied: 'Copied. Paste it into an email.',
  nameLabel: 'Field name', nameHelp: 'Up to 30 characters, in any language.', kindLabel: 'Type', kindFixed: 'The type can’t be changed after the field is created.',
  save: 'Save', cancel: 'Cancel', rename: 'Rename', renameOf: (n: string) => `Rename: ${n}`, delete: 'Delete', deleteOf: (n: string) => `Delete: ${n}`,
  renameTitle: 'Rename field', renameNote: 'Emails you already wrote with the old name keep working.',
  created: (n: string) => `Field “${n}” created.`, renamed: 'Renamed.', deleted: (n: string) => `Field “${n}” deleted.`,
  deleteTitle: (n: string) => `Delete “${n}”?`,
  deletePeople: (n: number) => (n === 0 ? 'No subscriber has a value in this field.' : `The value is deleted for ${people(n)}. It can’t be restored.`),
  deleteBlocked: 'It can’t be deleted yet. The field is used here:',
  deleteAffected: 'These emails will show the fallback word instead:',
  deleteAnyway: 'Delete field',
  useKinds: { group: 'Smart group', broadcast: 'Campaign', automation: 'Automation', template: 'Template' } as Record<string, string>,
  untitled: 'No subject',
  countMoved: 'The number changed meanwhile. Check again before deleting.',
  loadUse: 'Checking where the field is used…',
  ownerOnly: 'Only the account owner can add or change fields.',
};

export const ops = {
  label: 'Condition', value: 'Value', days: 'Number of days', month: 'Month',
  list: 'Values, one on each line', from: 'From', to: 'To', dayMonth: 'Day and month', dayMonthPlaceholder: '3.12',
  text: { is: 'is', is_not: 'is not', any_of: 'is one of these', none_of: 'is none of these', contains: 'contains', not_contains: 'does not contain', starts: 'starts with', not_starts: 'does not start with', not_empty: 'is filled in', empty: 'is empty' } as Record<string, string>,
  number: { eq: 'equals', ne: 'is not equal to', gt: 'is more than', lt: 'is less than', range: 'is between', not_empty: 'is filled in', empty: 'is empty' } as Record<string, string>,
  date: { day_within: 'day and month fall in the coming days', day_on: 'falls on a day of the year', month: 'falls in the month', on: 'is the date', before: 'is before', after: 'is after', between: 'is between dates', last_days: 'was in the last days', next_days: 'is in the coming days', ago: 'was exactly … ago', not_empty: 'is filled in', empty: 'is empty' } as Record<string, string>,
  months: ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'],
  incomplete: 'Complete the value to filter.',
  noFields: 'No fields yet. Create one on the “Fields” tab.',
  apply: 'Filter',
};
export function describeField(field: string, op: string, value: string, to = ''): string {
  switch (op) {
    case 'is': case 'eq': return `${field}: ${value}`;
    case 'is_not': case 'ne': return `${field} is not ${value}`;
    case 'any_of': return `${field} is one of: ${value}`;
    case 'none_of': return `${field} is none of: ${value}`;
    case 'contains': return `${field} contains “${value}”`;
    case 'not_contains': return `${field} doesn’t contain “${value}”`;
    case 'starts': return `${field} starts with “${value}”`;
    case 'not_starts': return `${field} doesn’t start with “${value}”`;
    case 'range': case 'between': return `${field} between ${value} and ${to}`;
    case 'last_days': return `${field} is a date in the last ${days(Number(value))}`;
    case 'next_days': return `${field} is a date in the next ${days(Number(value))}`;
    case 'ago': return `${field} exactly ${days(Number(value))} ago`;
    case 'day_on': return `${field} falls on ${value}, every year`;
    case 'gt': return `${field} over ${value}`;
    case 'lt': return `${field} under ${value}`;
    case 'on': return `${field} on ${value}`;
    case 'before': return `${field} before ${value}`;
    case 'after': return `${field} after ${value}`;
    case 'day_within': return Number(value) === 1 ? `${field} is today` : `${field} within the next ${days(Number(value))}`;
    case 'month': return `${field} in ${ops.months[Number(value) - 1] ?? value}`;
    case 'empty': return `${field} is empty`;
    default: return `${field} is filled in`;
  }
}
export const missingField = 'a deleted field';

export const rules = {
  fieldLabel: 'Field', chooseField: 'Choose a field…',
  fieldGone: 'The field in the condition no longer exists. Choose another.',
};

export const profile = {
  title: 'Details', edit: 'Edit', editTitle: 'Edit details', name: 'Name', noName: 'Not known yet', nameHelp: 'The name used to greet them in emails.',
  empty: 'Empty', save: 'Save', cancel: 'Cancel', saved: 'Details saved.', lastSent: 'Last send', neverSent: 'Nothing has been sent to them yet',
  noFields: 'You can also keep your own details here, like town or date of birth.', toFields: 'Create a field',
  datePlaceholder: '3.12.1985',
  groups: 'Groups', noGroups: 'Not in any group.', addGroup: 'Add to group', removeGroup: (n: string) => `Remove from ${n}`, smartHint: 'By conditions',
  added: (n: string) => `Added to “${n}”.`, removed: (n: string) => `Removed from “${n}”.`,
  note: 'Private note', noteHelp: 'Only you see it. It doesn’t appear in emails, in exports or to the assistant.', noteSave: 'Save note', noteSaved: 'Note saved.', noteAt: (when: string) => `Updated ${when}`,
  noteHidden: 'Private notes are shown to the account owner only.',
};

export const history = {
  title: 'History', lead: 'What came into the list, what left it and what changed in it, and who did it.',
  tabs: { all: 'All', imports: 'Imports', exports: 'Exports', bulk: 'Bulk actions', fields: 'Fields' } as Record<HistoryKey, string>,
  empty: 'Nothing here yet', emptyBody: 'File imports, exports and bulk actions will appear here.',
  loadMore: 'Load more',
  by: (who: string) => who, system: 'System',
  importTitle: (source: string) => (source === 'manual_one' ? 'Added by hand' : source === 'file_csv' || source === 'file_xlsx' ? 'Import from a file' : 'Import from a pasted list'),
  importStatus: {
    uploaded: 'Processing', parsing: 'Processing', staged: 'Waiting for column matching', mapped: 'Waiting for your review', ready: 'Waiting to send invitations',
    committing: 'Being added to the list', committed: 'Finished', halted: 'Stopped', failed: 'Failed', expired: 'Expired before it was finished', cancelled: 'Cancelled',
  } as Record<string, string>,
  open: 'Open',
  rows: (n: number) => count(n, '1 row in the file', '2 rows in the file', (x) => `${x} rows in the file`),
  facts: {
    invited: (n: number) => count(n, '1 invitation', '2 invitations', (x) => `${x} invitations`),
    confirmed: (n: number) => `${num(n)} confirmed`,
    waiting: (n: number) => `${num(n)} not yet confirmed`,
    bounced: (n: number) => count(n, '1 address bounced', '2 addresses bounced', (x) => `${x} addresses bounced`),
    declined: (n: number) => `${num(n)} declined`,
  },
  skippedTitle: (n: number) => count(n, '1 row wasn’t added', '2 rows weren’t added', (x) => `${x} rows weren’t added`),
  skippedLater: (n: number) => count(n, '1 row won’t be added', '2 rows won’t be added', (x) => `${x} rows won’t be added`),
  skipped: {
    already_on_list: 'Already on the list', duplicate_in_file: 'Appear twice in the file', invalid_syntax: 'Invalid address', role_address: 'An organisation’s general address', platform_domain: 'A system address',
    owner_address: 'Your address', not_invitable: 'Can’t be invited', excluded: 'Left out by you',
  } as Record<string, string>,
  skippedOther: 'Another reason',
  exported: (rows: number, all: boolean) => (all ? `Exported the whole list: ${people(rows)}` : `Exported ${people(rows)}`),
  bulk: (action: string, n: number, group: string | null, remaining = 0): string => {
    if (remaining > 0) return bulk.partial(n, remaining);
    const g = group === null ? 'a deleted group' : `“${group}”`;
    return action === 'add_to_group' ? `${people(n)} added to ${g}` : action === 'remove_from_group' ? `${people(n)} removed from ${g}` : `${people(n)} unsubscribed`;
  },
  fieldCreated: (n: string) => `Field “${n}” created`,
  fieldRenamed: (was: string, n: string) => `Field “${was}” is now “${n}”`,
  fieldDeleted: (n: string, k: number) => (k === 0 ? `Field “${n}” deleted` : `Field “${n}” deleted, with its values for ${people(k)}`),
  importFields: (n: number) => `Details updated from a file for ${people(n)} already on the list`,
};

export const cleanup = {
  title: 'List cleanup',
  lead: 'A clean list lands in inboxes better. Nothing is deleted from here by itself: you check and decide.',
  active: (n: number) => `The list has ${n === 1 ? '1 active subscriber' : `${num(n)} active subscribers`} right now.`,
  pendingTitle: 'Haven’t confirmed', pendingNone: 'No one is waiting to confirm.',
  pending: (n: number) => count(n, '1 subscriber got a confirmation request and hasn’t answered. They get no campaigns.', '2 subscribers got a confirmation request and haven’t answered. They get no campaigns.', (x) => `${x} subscribers got a confirmation request and haven’t answered. They get no campaigns.`),
  pendingExpiry: (when: string) => `There’s nothing to do: an unanswered request is deleted by itself. The next one on ${when}.`,
  bouncedTitle: 'Bounced addresses', bouncedNone: 'No bounced addresses.',
  bounced: (n: number) => count(n, '1 address can’t be reached. We’ve already stopped sending to it.', '2 addresses can’t be reached. We’ve already stopped sending to them.', (x) => `${x} addresses can’t be reached. We’ve already stopped sending to them.`),
  bouncedTip: 'If you know the people, ask them for a new address. They’ll need to sign up from it themselves.',
  silentTitle: 'Quiet for a long time', silentLabel: 'How long with no sign of life',
  silentRanges: { 90: 'three months', 180: 'six months', 365: 'a year', 730: 'two years' } as Record<number, string>,
  silentNone: 'No one has been quiet that long.',
  silent: (n: number, range: string) => count(n, `1 active subscriber hasn’t asked for a file or written to our addresses for ${range}.`, `2 active subscribers haven’t asked for a file or written to our addresses for ${range}.`, (x) => `${x} active subscribers haven’t asked for a file or written to our addresses for ${range}.`),
  silentHonest: 'Quiet isn’t proof. We don’t measure opens, and replies that go straight to your inbox don’t pass through us. They may be reading every email.',
  silentAdvice: 'Before removing anyone, it’s worth asking. Make a group, send it a short goodbye email, and keep those who answer.',
  show: 'Show in list', makeGroup: 'Create a smart group', openGroup: 'Open the group', write: 'Write a goodbye email', groupName: (range: string) => `Quiet for ${range}`,
  groupMade: (n: string) => `The group “${n}” is ready. Choose it when you send the email.`,
};

export const smart = {
  lead: 'A smart group updates itself: whoever matches the conditions comes in, and whoever no longer matches goes out.',
  suggestionsTitle: 'Ready-made groups', suggestionsHelp: 'One click creates the group. You can also change the conditions first, or later.',
  adapt: 'Adapt', adaptOf: (n: string) => `Adapt ${n} before creating it`,
  mine: 'Your smart groups', none: 'No smart groups yet', noneBody: 'Start from a ready-made group, or build your own conditions.',
  synced: 'Last updated', newSmart: 'New smart group', create: 'Create', created: (n: string) => `Group “${n}” created.`, createOf: (n: string) => `Create the group ${n}`, exists: 'Already created', existsOf: (n: string) => `Already created. Open the group ${n}`,
  matching: (n: number) => (n === 0 ? 'No one right now' : people(n)),
  items: {
    new_month: { name: 'New this month', why: 'Joined in the last 30 days. A good time to introduce yourself.' },
    asked_files: { name: 'Received files they asked for', why: 'Asked for at least one file and received it. They read and respond.' },
    never_asked: { name: 'Haven’t received a file yet', why: 'You haven’t sent them any file at their request. They may not know they can ask. Tell them how to ask.' },
    active_quarter: { name: 'Active in the last quarter', why: 'Received a file they asked for or wrote to our addresses in the last 90 days.' },
    never_mailed: { name: 'Haven’t received a campaign yet', why: 'They joined and have not been sent a campaign or automation email. A good place to start.' },
    not_mailed: { name: 'Waiting to hear from you', why: 'On the list for two months, and sent no campaign or automation email in the last 60 days.' },
    full_boxes: { name: 'Full or unavailable mailboxes', why: 'At least three emails to them were temporarily refused in the last 90 days. Worth checking with them another way.' },
    silent: { name: 'No sign of life for six months', why: 'Haven’t asked for a file or written to our addresses. They may be reading quietly.' },
  } as Record<string, { name: string; why: string }>,
  dayWeek: (field: string, birthday: boolean) => (birthday
    ? { name: 'Birthday this week', why: 'Celebrating today or in the next six days. A short greeting is remembered.' }
    : { name: `This week: ${field}`, why: `“${field}” falls today or in the next six days, every year.` }),
};

export const importing = {
  fieldsGroup: 'Your fields', newField: 'New field…', twoField: 'Two columns point to the same field. Keep only one.',
  mappingGone: 'One of the fields was deleted meanwhile. Choose again.',
  issues: (field: string, n: number) => count(n, `1 cell in “${field}” couldn’t be read and will stay empty.`, `2 cells in “${field}” couldn’t be read and will stay empty.`, (x) => `${x} cells in “${field}” couldn’t be read and will stay empty.`),
  issuesHelp: 'A number takes digits only, and a date is day first: 3.12.1985.',
  existingTitle: (n: number) => count(n, '1 subscriber in the file is already on the list', '2 subscribers in the file are already on the list', (x) => `${x} subscribers in the file are already on the list`),
  existingBody: 'You can update their fields from the file. A value in the file replaces the existing one, an empty cell deletes nothing, and their sign-up status doesn’t change.',
  existingAction: 'Update their details', existingDone: (n: number) => `Updated the details of ${people(n)}.`, existingWas: (when: string) => `Their details were updated on ${when}.`,
  existingNone: 'The file has no details to update.',
};

export const lint = {
  noFallback: (token: string) => ({ what: `The field ${token} is left empty for people with no value in it.`, why: 'Their sentence will look broken.', fix: `Add fallback words after a vertical bar, for example ${token.replace(/\s*\|?\s*\}$/, '')}|other words}.` }),
};

export const insert = {
  title: 'Add a reader detail', orField: 'Or a field of your own', noField: 'None',
  fallbackField: 'What should it say when we don’t have this detail?',
  noFallback: 'Without a fallback word there’s a gap for people who don’t have the detail.',
};

export const errors: Record<string, string> = {
  field_name_required: 'Enter a field name.', field_name_too_long: 'The name is too long. Up to 30 characters.', field_name_letters: 'The name can hold letters, digits, spaces and hyphens, with at least one letter.',
  field_name_reserved: 'This name is reserved. Choose another.', field_name_taken: 'A field with this name already exists.', field_kind_required: 'Choose a type.',
  field_limit: 'You’ve reached the maximum number of fields.', field_renamed_too_often: 'This field was renamed too many times. Create a new one.', not_found: 'This no longer exists. Refresh the page.', field_not_found: 'The field no longer exists.', field_in_use: 'The field is in use, so it can’t be deleted yet.',
  review_changed: 'Something changed meanwhile. Check again.',
  name_too_long: 'The name is too long.', note_too_long: 'The note is too long.', filter_invalid: 'This filter isn’t valid.', nothing_selected: 'Nobody is selected.',
  unknown_subscribers: 'Some of the selected people are no longer on the list. Select again.', group_required: 'Choose a group.', group_is_smart: 'This is a smart group. Its members are set by conditions.', group_archived: 'The group is archived.', group_not_saved: 'Save the group first.',
  suggestion_gone: 'This suggestion is no longer available.', group_group_limit: 'You’ve reached the maximum number of groups.', nothing_to_update: 'The file has no details to update.',
  owner_only: 'Only the account owner can do this.', rule_field_not_found: rules.fieldGone,
};
export const takenBefore = (now: string): string => `The field “${now}” used this name before, and old emails still use it. Choose another name.`;
export const valueProblem: Record<string, string> = {
  too_long: 'Too long. Up to 200 characters.', not_a_number: 'Enter a number only.', not_a_date: 'Enter a date, day first: 3.12.1985.',
};
export const saveFailed = 'We couldn’t save. Try again.';
export const loadFailed = 'We couldn’t load this.';
export const retry = 'Try again';
