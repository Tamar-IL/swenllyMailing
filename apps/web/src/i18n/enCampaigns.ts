/** English twin of `heCampaigns.ts`. */
import { formatNumber, plural } from '../lib/format.ts';

const mailings = (n: number): string => plural(n, { one: '1 campaign', two: '2 campaigns', many: '{n} campaigns' });
const drafts = (n: number): string => plural(n, { one: '1 draft', two: '2 drafts', many: '{n} drafts' });

export const tabs = { label: 'Campaign types', sent: 'Sent', drafts: 'Drafts', outbox: 'Outbox', archive: 'Archive' } as const;

export const toolbar = {
  search: 'Search by name or subject',
  clearSearch: 'Clear search',
  sort: 'Sort',
  sorts: { newest: 'Newest first', oldest: 'Oldest first', name: 'By name' },
  outboxSorts: { newest: 'Latest first', oldest: 'Soonest first', name: 'By name' },
  filters: (active: number): string => (active === 0 ? 'Filter' : `Filter (${formatNumber(active)})`),
  audience: 'Recipients',
  anyAudience: 'All audiences',
  everyone: 'All subscribers',
  unchosen: 'Not chosen yet',
  archivedGroup: (name: string): string => `${name} (archived)`,
  folder: 'Folder',
  anyFolder: 'All folders',
  noFolder: 'No folder',
  goneFolder: 'The folder was deleted',
  goneGroup: 'The group was deleted',
  folderOption: (name: string, n: number): string => `${name} (${formatNumber(n)})`,
  manageFolders: 'Manage folders',
  from: 'From date',
  to: 'To date',
  clear: 'Clear filters',
} as const;

export const list = {
  label: (tab: string): string => `Campaign list: ${tab}`,
  selectAll: (n: number): string => (n === 1 ? 'Select the campaign shown' : `Select all ${formatNumber(n)} shown`),
  select: (name: string): string => `Select ${name}`,
  notShown: (n: number): string => (n === 1 ? '1 more isn’t shown and won’t be selected.' : `${formatNumber(n)} more aren’t shown and won’t be selected.`),
  shown: (shown: number, total: number): string => `Showing ${formatNumber(shown)} of ${formatNumber(total)}`,
  more: 'Show more',
  moreFailed: 'We couldn’t load more. Try again.',
  noSubject: 'No subject',
  subject: (s: string): string => `Subject: ${s}`,
  inFolder: (name: string): string => `Folder: ${name}`,
  to: (audience: string): string => `To: ${audience}`,
  groupGone: 'The group was deleted',
  edited: (when: string): string => `Edited ${when}`,
  sentAt: (when: string): string => `Sent ${when}`,
  scheduledFor: (when: string): string => `Sends ${when}`,
  plannedFor: (when: string): string => `Planned for ${when}`,
  startedAt: (when: string): string => `Started sending ${when}`,
  cancelledAt: (when: string): string => `Cancelled ${when}, before it was sent`,
  archivedAt: (when: string): string => `Archived ${when}`,
  held: (when: string): string => `Waiting for the rest day to end. Resumes ${when}.`,
  underReview: 'Send screen is open',
  nextWindow: (when: string): string => `The next batch goes out ${when}.`,
} as const;

export const numbers = {
  label: (name: string): string => `Figures for ${name}`,
  sent: 'Sent',
  bounced: 'Bounced',
  unsubscribed: 'Unsubscribed',
  complained: 'Spam',
  fileRequests: 'Asked for a file',
  note: 'Unsubscribes, complaints and file requests are counted for a week after sending.',
} as const;

export const steps = {
  label: 'Campaign steps',
  content: 'Content',
  audience: 'Recipients',
  send: 'Send',
  part: (step: string): string => `${step} step`,
  aria: (step: string, state: string): string => `${step}: ${state}`,
  done: 'Ready',
  missing: {
    no_subject: 'No subject',
    empty: 'No content',
    blocked: 'Something to fix',
    unfinished: 'Something unfinished',
    unchosen: 'No recipients chosen',
    group_gone: 'The group was deleted',
    group_unusable: 'The group isn’t available',
    group_empty: 'No one would get it',
    nobody: 'No active subscribers',
  } as Record<string, string>,
  sendWaits: 'After the two steps',
  sendReady: 'Ready to review and send',
  sendWarnings: (n: number): string => plural(n, { one: '1 note to check', two: '2 notes to check', many: '{n} notes to check' }),
} as const;

export const menu = {
  open: (name: string): string => `Actions: ${name}`,
  of: (action: string, name: string): string => `${action}: ${name}`,
  edit: 'Edit',
  report: 'Full report',
  preview: 'Preview',
  rename: 'Rename',
  move: 'Move to folder',
  test: 'Send me a test',
  template: 'Save as template',
  cancel: 'Cancel sending',
  archive: 'Archive',
  unarchive: 'Restore from archive',
  delete: 'Delete',
} as const;

export const bulk = {
  label: 'Actions on selected',
  selected: (n: number): string => plural(n, { one: '1 campaign selected', two: '2 campaigns selected', many: '{n} campaigns selected' }),
  clear: 'Clear selection',
} as const;

export const remove = {
  title: (n: number): string => `Delete ${drafts(n)}?`,
  body: (n: number): string => (n === 1 ? 'The draft is deleted for good and can’t be restored.' : 'The drafts are deleted for good and can’t be restored.'),
  go: (n: number): string => `Delete ${drafts(n)}`,
  done: (n: number): string => (n === 1 ? 'Draft deleted.' : `${drafts(n)} deleted.`),
  reviewTitle: 'The send screen is open',
  reviewBody: (n: number): string => (n === 1
    ? 'The send screen for this draft is open, perhaps in another tab. If you delete it, it can’t be sent.'
    : `The send screen is open for ${drafts(n)}, perhaps in another tab. If you delete them, they can’t be sent.`),
  reviewGo: 'Delete anyway',
} as const;

export const archive = {
  done: (n: number): string => (n === 1 ? 'Campaign archived. Its report is kept.' : `${mailings(n)} archived. Their reports are kept.`),
  undone: (n: number): string => (n === 1 ? 'The campaign is back on the list.' : `${mailings(n)} are back on the list.`),
  why: 'A sent campaign isn’t deleted, because it is the record of what you sent. You can archive it.',
  nothing: 'The selected campaigns were cancelled before sending and stay here.',
} as const;

export const refusals = {
  title: 'Some weren’t done',
  lines: {
    not_found: (n: number): string => `${mailings(n)}: no longer exists.`,
    automation_step: (n: number): string => `${mailings(n)}: part of an automation.`,
    not_a_draft: (n: number): string => `${mailings(n)}: already scheduled or sent, so not deleted.`,
    under_review: (n: number): string => `${mailings(n)}: the send screen is open.`,
    not_finished: (n: number): string => `${mailings(n)}: still sending.`,
  } as Record<string, (n: number) => string>,
} as const;

export const cancelling = {
  title: 'Cancel sending?',
  bodyScheduled: 'The campaign won’t be sent. You can reopen it as a draft.',
  bodySending: 'People who already got it have it. It won’t go to anyone else.',
  keep: 'Keep sending',
  go: 'Cancel sending',
  doneTitle: 'Sending cancelled',
  doneBody: (alreadySent: number): string => (alreadySent === 0 ? 'Nothing went out.'
    : plural(alreadySent, { one: '1 email had already gone out.', two: '2 emails had already gone out.', many: '{n} emails had already gone out.' })),
  reopen: 'Open as a new draft',
  failed: 'We couldn’t cancel. Check the campaign’s status and try again.',
  tooLate: 'Sending has finished, so it can’t be cancelled.',
} as const;

export const naming = {
  title: 'Campaign name',
  label: 'Internal name',
  help: 'Only you see the name. Without one, the campaign is listed by its subject.',
  placeholder: 'For example: Weekly newsletter, April',
  save: 'Save',
  saved: 'Name saved.',
  waiting: 'The name is saved with the draft.',
} as const;

export const folders = {
  moveTitle: (n: number): string => (n === 1 ? 'Move to which folder?' : `Move ${mailings(n)} to which folder?`),
  move: 'Move',
  moved: (n: number): string => (n === 1 ? 'Campaign moved.' : `${mailings(n)} moved.`),
  create: 'New folder',
  name: 'Folder name',
  createGo: 'Create',
  manageTitle: 'Folders',
  manageBody: 'Folders help you find campaigns. They change nothing for readers.',
  none: 'No folders yet.',
  count: mailings,
  rename: 'Rename',
  renameOf: (name: string): string => `Rename ${name}`,
  remove: 'Delete',
  removeOf: (name: string): string => `Delete the folder ${name}`,
  removeTitle: (name: string): string => `Delete the folder “${name}”?`,
  removeBody: (n: number): string => (n === 0 ? 'The folder is empty.' : `The ${mailings(n)} inside aren’t deleted. They stay on the list, with no folder.`),
  removeGo: 'Delete folder',
  save: 'Save',
} as const;

export const paused = {
  elsewhere: (n: number): string => plural(n, { one: '1 campaign is paused and waiting for you.', two: '2 campaigns are paused and waiting for you.', many: '{n} campaigns are paused and waiting for you.' }),
  show: 'Review',
} as const;

export const empty = {
  sent: { title: 'No campaigns sent yet', body: 'Every campaign you send appears here, with its figures.' },
  drafts: { title: 'No drafts', body: 'Every campaign you start is saved here automatically, so you can come back to it.' },
  outbox: { title: 'Nothing is waiting to go out', body: 'Scheduled, sending and paused campaigns appear here.' },
  archive: { title: 'The archive is empty', body: 'Campaigns you archive, and campaigns cancelled before sending, are kept here.' },
  filtered: 'No campaign here matches your search',
  elsewhere: 'There are matches elsewhere:',
  jump: (tab: string, n: number): string => `${tab} (${formatNumber(n)})`,
} as const;

export const preview = {
  title: 'Preview',
  thumb: (name: string): string => `Preview of ${name}`,
  frame: 'What the email looks like',
} as const;

export const composerGone = {
  title: 'This draft was deleted.',
  body: 'It was deleted from the campaign list, perhaps in another tab. What you wrote is still on screen.',
  keep: 'Save as a new draft',
} as const;

export const report = {
  stepTitle: 'An automation email', wordsHidden: 'This email is being edited. Its text will appear here once an owner approves it.',
  peopleHidden: 'Only numbers are shown here. Names and addresses are shown only to people who can see subscribers.',
  leftCount: (n: number): string => (n === 0 ? 'No one left.' : n === 1 ? '1 person left.' : `${formatNumber(n)} people left.`),
  leftNote: 'Anyone removed within a week of getting this campaign. Someone removed after several campaigns is listed under each.',
  firstOf: (shown: number, all: number): string => `Showing the latest ${formatNumber(shown)} of ${formatNumber(all)}.`,
};

export const review = {
  blocked: (n: number): string => plural(n, { one: '1 active subscriber won’t get this: the address is blocked from sending, or has no valid sign-up confirmation.',
    two: '2 active subscribers won’t get this: the addresses are blocked from sending, or have no valid sign-up confirmation.',
    many: '{n} active subscribers won’t get this: the addresses are blocked from sending, or have no valid sign-up confirmation.' }),
};

export const common = { cancel: 'Cancel', close: 'Close' } as const;

export const errors = {
  failed: 'That didn’t work. Try again.',
  codes: {
    owner_only: 'Only the account owner can do this.',
    name_required: 'Enter a name.',
    name_too_long: 'The name is too long.',
    name_invalid: 'The name isn’t valid.',
    folder_name_taken: 'A folder with this name already exists.',
    folder_limit: 'You’ve reached the maximum number of folders. Delete one and try again.',
    folder_not_found: 'The folder no longer exists.',
    not_found: 'The campaign no longer exists.',
  } as Record<string, string>,
} as const;
