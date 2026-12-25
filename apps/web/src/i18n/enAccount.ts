/** English twin of `heAccount.ts`. The unsubscribe words and the sample question readers get are the Hebrew ones: they are mail. */
import { plural } from '../lib/format.ts';
import * as he from './heAccount.ts';

const people = (x: number): string => plural(x, { one: '1 person', two: '2 people', many: '{n} people' });
const mails = (x: number): string => plural(x, { one: '1 email', two: '2 emails', many: '{n} emails' });

export const role = { owner: 'Owner', member: 'Editor', viewer: 'Viewer', bookkeeper: 'Bookkeeper' } as const;
export const roleExplained = {
  owner: 'Can do everything: send, approve, manage subscribers, settings and the team.',
  member: 'Prepares campaigns, templates, automations, files and pictures. Can’t send, approve, download lists, or change subscribers or settings.',
  viewer: 'Sees figures and reports. Can’t see subscribers’ details or change anything.',
  bookkeeper: 'Sees the plan and its usage. Can’t see subscribers, campaigns or reports.',
} as const;
export const areas = { campaigns: 'Campaigns and templates', automations: 'Automations', subscribers: 'Viewing subscribers', files: 'Files', reports: 'Reports' } as const;
export const areasOnly = (names: readonly string[]): string => `Editor, only in: ${names.join(', ')}.`;

export const header = {
  cannotCheck: 'We can’t check the system right now. We’re trying again.',
  business: (name: string) => `Business: ${name}. Switch business`,
  businessesTitle: 'Your businesses',
  openNow: 'Open now',
  openBusiness: (name: string) => `Go to ${name}`,
  joinWithCode: 'I have an invite code',
  onlyOne: 'One account can belong to several businesses.',
  switchFailed: 'We couldn’t switch to that business. Try again.',
  loadFailed: 'We couldn’t load your list of businesses.',
  menu: 'Account menu',
  menuWithProblem: (problem: string) => `Account menu. Note: ${problem}`,
  address: 'Sign-up address',
  settings: 'Settings',
  help: 'Help',
  theme: 'Appearance',
  themes: { system: 'Same as device', light: 'Light', dark: 'Dark' },
} as const;

export const bell = {
  open: 'Notifications',
  openWith: (x: number) => plural(x, { one: 'Notifications, 1 new', two: 'Notifications, 2 new', many: 'Notifications, {n} new' }),
  title: 'Notifications',
  fresh: 'New',
  empty: 'Nothing is waiting for you.',
  failed: 'We couldn’t load notifications.',
  settings: 'Choose which emails you get',
} as const;

export const changed = {
  title: 'You’ve switched to another business',
  body: 'Another business was opened in a different tab, so you can’t keep working on the previous one here. Nothing was saved or sent to the wrong business.',
  copyFirst: 'If you wrote something here that isn’t saved, copy it before you continue.',
  stay: 'Wait, let me copy it first',
  go: 'Go to the open business',
} as const;

export const nav = {
  title: 'Settings',
  label: 'Settings sections',
  back: 'All settings',
  business: 'Business details', sending: 'Sending', brand: 'Brand', signup: 'Sign-up', removal: 'Unsubscribe', preferences: 'Subscriber choices',
  notifications: 'Email notifications', team: 'Team', plan: 'Plan & usage', connections: 'Connections & assistant',
  about: {
    business: 'Name, address, phone, time zone, and the details at the bottom of every campaign',
    sending: 'Where replies go, and the advertising label',
    brand: 'Colours, font and logo for new campaigns',
    signup: 'How people join, your addresses and the welcome email',
    removal: 'How people leave the list, and the question why',
    preferences: 'Which messages each person gets, by their own choice',
    notifications: 'Which emails you get from us',
    team: 'Who else can sign in to the business, and what they may do',
    plan: 'How much you’ve sent, how much is left, and what happens when it runs out',
    connections: 'Google Drive and the assistant',
  },
} as const;

export const ownerOnly = {
  title: 'This screen is for owners only',
  body: 'You’re signed in as an editor. To change something here, ask an owner.',
  turnOn: 'Only an owner can turn on an automation. What you prepared is saved.',
} as const;

/** A screen that is not part of this person's role. */
export const refused = {
  title: 'This screen isn’t open to you',
  youAre: (name: string) => `Your role in this business: ${name}.`,
  ask: 'Need this screen too? Ask an owner of the business.',
} as const;

export const save = {
  unsaved: 'You have unsaved changes.',
  save: 'Save',
  discard: 'Discard changes',
  saved: 'Changes saved.',
  leaveTitle: 'Leave without saving?',
  leaveBody: 'The changes you made on this screen aren’t saved yet.',
  leave: 'Leave without saving',
  stay: 'Stay here',
  noLink: 'You can’t put a link here. It won’t open for some readers.',
  tooLong: 'The text is too long.',
  required: 'This field is required.',
} as const;

export const approved = {
  title: 'Some emails are already approved',
  body: (x: number) => `${mails(x)} ${x === 1 ? 'was' : 'were'} approved with the previous details and ${x === 1 ? 'hasn’t' : 'haven’t'} reached everyone yet. Which details should ${x === 1 ? 'it' : 'they'} go out with?`,
  keep: 'The previous details',
  keepHelp: 'Exactly as you approved. The new details appear in future emails.',
  update: 'The new details',
  updateHelp: 'For everyone who hasn’t received it yet. What was already sent doesn’t change.',
  automation: 'Automation',
  confirm: 'Save',
  cancel: 'Cancel',
  more: (x: number) => plural(x, { one: 'And 1 more', two: 'And 2 more', many: 'And {n} more' }),
} as const;

export const business = {
  detailsAbout: 'These details stay with you. Readers see them only if you put them in the sender line below.',
  website: 'Website', websiteHelp: 'Optional.',
  address: 'Address', phone: 'Phone', contact: 'Contact person', contactHelp: 'Who to contact at your business.',
  zone: 'Time zone', zoneHelp: 'Used for the times shown here, for scheduling campaigns and for the daily summary. Proof of consent is always in Israel time, and Shabbat and holiday times always follow Jerusalem.',
  footer: 'What’s written at the bottom of every campaign',
  footerAbout: 'The law requires every marketing campaign to say who sent it and how to contact them.',
  suggest: 'Fill in from the details above',
  suggested: (line: string) => `Suggestion: ${line}`,
  preview: 'What readers will see',
  previewStale: 'Loading preview…',
  previewFailed: 'We couldn’t show the footer. Try again in a moment.',
  locked: 'The name and details follow what you write. The unsubscribe instructions and reply-to address are fixed: without them you may not send.',
  missingLine: 'You can’t send a campaign without the sender line.',
} as const;

export const zones: Record<string, string> = {
  'Asia/Jerusalem': 'Israel', 'Europe/London': 'London', 'Europe/Brussels': 'Brussels and Antwerp', 'Europe/Paris': 'Paris', 'Europe/Amsterdam': 'Amsterdam',
  'Europe/Zurich': 'Zurich', 'Europe/Vienna': 'Vienna', 'Europe/Berlin': 'Berlin', 'Europe/Budapest': 'Budapest', 'Europe/Rome': 'Rome', 'Europe/Madrid': 'Madrid',
  'Europe/Gibraltar': 'Gibraltar', 'Europe/Kyiv': 'Kyiv', 'Europe/Moscow': 'Moscow', 'Europe/Istanbul': 'Istanbul', 'Asia/Dubai': 'Dubai',
  'Asia/Singapore': 'Singapore', 'Asia/Hong_Kong': 'Hong Kong', 'Asia/Tokyo': 'Tokyo', 'Australia/Melbourne': 'Melbourne', 'Australia/Sydney': 'Sydney',
  'Africa/Johannesburg': 'Johannesburg', 'America/New_York': 'New York', 'America/Toronto': 'Toronto and Montreal', 'America/Chicago': 'Chicago',
  'America/Denver': 'Denver', 'America/Los_Angeles': 'Los Angeles', 'America/Mexico_City': 'Mexico City', 'America/Panama': 'Panama',
  'America/Sao_Paulo': 'São Paulo', 'America/Argentina/Buenos_Aires': 'Buenos Aires',
};
/** `Israel time`. A zone that is not listed is shown by its own identifier. */
export const clockOf = (zone: string): string => `${zones[zone] ?? zone} time`;

export const sending = {
  replies: 'Where replies go',
  label: 'Marketing emails',
  labelAlways: 'Every campaign goes out with [פרסומת] (advertisement) at the start of its subject. We add it for you.',
  labelWhy: 'The law requires advertising emails to be marked this way, so it can’t be switched off.',
} as const;

export const signup = {
  how: 'How people join',
  addresses: 'Your addresses',
  welcome: 'Welcome email',
  kit: 'A sign, a card and ready text to promote sign-up',
} as const;

export const removal = {
  words: he.removal.words,
  how: 'How to leave the list',
  why: 'Ask why',
  ask: 'Add a short question to the email that confirms the removal: why did you unsubscribe?',
  askHelp: 'The person is already removed before the question is sent. If they don’t answer, nothing happens. If they reply with a number from one to four, the answer is only counted in your reports.',
  sample: 'The question looks like this (sent in Hebrew)',
  sampleText: he.removal.sampleText,
  report: 'Reasons report',
} as const;

export const notifications = {
  about: (to: string) => `These emails go to ${to}, the business’s reply-to address.`,
  digest: 'Daily summary',
  digestHelp: 'What happened in the last 24 hours: sign-ups, campaigns, file requests and blocked emails. Especially useful when you can’t easily get to the screen.',
  hour: 'What time', hourOption: (h: number) => `${String(h).padStart(2, '0')}:00`,
  hourHelp: (zone: string) => `${zone}.`,
  events: 'When something happens',
  done: 'A campaign finished', doneHelp: 'How many got it and how many didn’t.',
  newSubscribers: 'New subscribers', newSubscribersHelp: 'One email for each hour in which someone joined, not one per person.',
  import: 'An import finished', importHelp: 'How many invitations went out.',
  trouble: 'Many bad addresses or complaints', troubleHelp: 'Before it hurts your sending. Once a week at most.',
  always: 'Always sent, can’t be turned off',
  alwaysList: [
    'A campaign or automation that stopped, and a campaign that didn’t go out or went out only in part',
    'Sending for the business was stopped',
    'Codes for signing in and changing an address',
    'Someone joined the team, was removed or became an owner',
  ],
} as const;

export const team = {
  about: 'Everyone signs in with their own address and password.',
  members: 'Team members', invites: 'Pending invitations',
  you: 'You', joined: (when: string) => `On the team since ${when}`,
  invite: 'Invite to the team', inviteEmail: 'Email address', inviteRole: 'What they may do', send: 'Send invitation',
  inviteAbout: 'We email them a code, with no link. The code works once, for seven days.',
  sent: (email: string) => `Invitation sent to ${email}.`,
  resend: 'Resend', resent: 'A new code was sent. The old one no longer works.',
  cancel: 'Cancel invitation', cancelled: 'Invitation cancelled. The code won’t work.',
  until: (when: string) => `Valid until ${when}`, expired: 'Expired. You can send it again.',
  invitedBy: (name: string) => `Invited by ${name}`,
  noInvites: 'No open invitations.',
  changeRole: 'Change role', changeTitle: (name: string) => `Role of ${name}`, saveRole: 'Save role',
  ownerWarning: 'An owner can send to the whole list, download it, change settings and remove you.',
  stepDown: 'This takes effect at once. Invitations they sent are cancelled.', stepDownSelf: 'This takes effect at once, and you can’t undo it yourself.',
  areasTitle: 'What they work on', areasHelp: 'Anything you leave out won’t appear for them. Names and addresses are shown only with “Viewing subscribers”.',
  areasNone: 'Choose at least one area.',
  compare: 'Compare the roles', compareWhat: 'Action', yes: 'Yes', no: 'No',
  can: {
    send: 'Send and approve', manage: 'Add, remove and download subscribers', settings: 'Change settings, connections and the team',
    prepare: 'Prepare campaigns, automations and files', people: 'See subscribers and their details', reports: 'See figures and reports', plan: 'See the plan and usage',
  },
  remove: 'Remove from team',
  removeTitle: (name: string) => `Remove ${name} from the team?`,
  removeBody: 'They are signed out of every device at once. What they prepared stays with you.',
  removeSelfTitle: 'Leave this business?',
  removeSelfBody: 'You are signed out at once. To come back you’ll need a new invitation.',
  removed: 'Removed from the team.', roleChanged: 'Role changed.',
  ownerAddressHere: 'The business’s replies and notifications arrive here.',
  ownerAddressNotOwner: (email: string) => `The business’s replies and notifications go to ${email}, and the person with that address isn’t an owner. Some of them include subscribers’ addresses.`,
  ownerAddressOutside: (email: string) => `The business’s replies and notifications go to ${email}. That address belongs to nobody on the team.`,
  ownerAddressLink: 'Change the address',
  more: (name: string) => `Options for ${name}`,
  keep: 'Cancel',
  lastOwner: 'The only owner. To change this, make someone else an owner first.',
} as const;

/** The server's refusal codes, for team actions and invitations. */
export const teamErrors: Record<string, string> = {
  areas_invalid: 'Choose at least one area.',
  already_member: 'This address is already on the team.',
  already_invited: 'There’s already an open invitation for this address. You can resend it.',
  team_full: 'The team is full.',
  too_many_invites: 'Too many invitations sent today. Try again tomorrow.',
  too_soon: 'The invitation was just sent. Wait a minute and try again.',
  too_many_sends: 'Too many invitations have already been sent to this address. Try again in a week.',
  address_complained: 'This address once marked an email of yours as spam, so an invitation can’t be sent to it.',
  owner_address: 'The business’s replies and notifications go to this address, and some of them include subscribers’ addresses. First move them to another address, in Settings, under “Sending”.',
  address_not_an_owner: 'This address belongs to someone on the team who isn’t an owner. Notifications sometimes include subscribers’ addresses, so they go only to an owner or to an address outside the team.',
  last_owner: 'A business must keep at least one owner.',
  invalid_address: 'That isn’t a valid email address.',
  not_found: 'This no longer exists. Refresh the screen.',
  invalid_code: 'The code is wrong or has expired. Check that this is the address the email reached, or ask for a new invitation.',
  too_many_attempts: 'Too many attempts. Try again in 15 minutes.',
  weak_password: 'The password is too short. At least 10 characters.',
  name_required: 'Enter your name.',
  invalid_credentials: 'Wrong password. Use the password of the account you already have.',
  failed: 'Something went wrong and nothing was changed. Try again.',
};

export const invite = {
  ownerAddress: 'You can’t join in this role yet: your address is registered as the address of the business itself. Ask whoever invited you to move the business’s reply-to address, then try again with the same code.',
  open: 'I have a team invitation',
  title: 'Join a team',
  intro: 'Enter the address the invitation was sent to, and the code from the email.',
  code: 'Invitation code', codeHelp: 'Three groups of four characters.',
  next: 'Continue',
  into: (businessName: string) => `You’re invited to ${businessName}`,
  as: (r: string) => `Role: ${r}`,
  name: 'Your name', newPassword: 'Choose a password', newPasswordHelp: 'At least 10 characters. You’ll use it every time you sign in.',
  existing: 'You already have an account with us. Enter its password.', password: 'Your password',
  join: 'Join',
  addTitle: 'Join another business',
  addIntro: (email: string) => `The code needs to arrive by email at your address, ${email}.`,
} as const;

const states: Record<string, { word: string; body: string | null }> = {
  trialing: { word: 'Trial', body: null },
  active: { word: 'Active', body: null },
  past_due: { word: 'Payment failed', body: 'Everything keeps working for now. We’ll try the charge again in the next few days, and if it doesn’t go through, sending stops.' },
  trial_expired: { word: 'Trial ended', body: 'You can’t send campaigns or upload files. Sign-ups, unsubscribes, file requests and proofs keep working.' },
  suspended: { word: 'Suspended', body: 'You can’t send campaigns or upload files. Sign-ups, unsubscribes, file requests and proofs keep working.' },
  canceled: { word: 'Cancelled', body: 'The account is read-only. People can still unsubscribe.' },
};
export const plan = {
  title: 'Your plan', usage: 'Usage this period',
  states, period: (from: string, to: string) => `Current period: ${from} to ${to}`,
  price: (shekels: string) => `₪${shekels} a month, VAT included`,
  next: (when: string, shekels: string) => `Next charge: ${when}, ₪${shekels}`,
  retry: (when: string, shekels: string) => `Next attempt to charge: ${when}, ₪${shekels}`,
  method: (label: string) => `Payment method: ${label}`,
  ending: (when: string) => `You asked to cancel. Everything keeps working until ${when}, then the account closes.`,
  review: 'The first send of a trial waits for our approval. You can already send yourself a test email.',
  off: 'There is currently no billing and no plan limit in this system. The numbers here are for your information only.',
  noPayment: 'Changing plan and paying aren’t available from this screen yet.',
  sends: 'Emails', subscribers: 'Active subscribers', storage: 'File storage',
  of: (used: string, limit: string) => `${used} of ${limit}`,
  sent: 'Sent', reserved: 'Reserved for emails on the way', left: 'Left',
  reservedHelp: 'When you approve a campaign, we reserve room for all its recipients, so it doesn’t stop halfway.',
  whenFull: 'What happens at the limit',
  whenFullList: [
    'A campaign that doesn’t fit in what’s left doesn’t go out at all, and you see how much is missing. It is never sent to only part of the list.',
    'People who join are added even when the list is full. If you go more than ten percent over, sending stops until you’re back under or you upgrade.',
    'When storage is full you can’t upload new files. Existing files keep being sent.',
    'Unsubscribing always works, whatever happens.',
  ],
  resets: (when: string) => `The count starts again on ${when}.`,
  near: 'Close to the limit.', full: 'Limit reached.',
  cancel: 'Cancel plan', cancelTitle: 'Cancel your plan?',
  cancelBody: (when: string) => `Everything keeps working until ${when}, and you won’t be charged again. After that you can’t send.`,
  cancelPastDueBody: 'We won’t try to charge again. Everything keeps working for a few more days, then you can’t send.',
  cancelNowBody: 'Cancelling takes effect at once, and you can’t send campaigns. The list and the proofs stay readable.',
  cancelDo: 'Cancel plan', cancelKeep: 'Keep it', cancelDone: (when: string) => `The plan will end on ${when}.`, cancelFailed: 'Cancelling didn’t work and nothing changed. Try again.',
  bar: 'Plan usage', barLeft: (x: number) => plural(x, { one: '1 email left', two: '2 emails left', many: '{n} emails left' }),
} as const;

export const reasons = {
  title: 'Why people unsubscribed',
  words: { too_many: 'Too many emails', not_relevant: 'The content isn’t for me', did_not_ask: 'I didn’t ask to join', other: 'Another reason' } as Record<string, string>,
  answered: (x: number) => `${people(x)} answered. Not everyone does.`,
  none: 'Nobody answered in this period.',
  off: 'You can ask people who unsubscribe why, in the email that confirms the removal.',
  turnOn: 'Turn on the question',
} as const;

export const cards: Record<'sending_stopped' | 'sending_stopped_complaint' | 'broadcast_paused' | 'files_waiting', { text: string; textOne: string; action: string }> = {
  sending_stopped: {
    text: 'Campaigns are stopped for a check: {n} emails came back from addresses that do not exist. We are checking and will resume.', textOne: 'Campaigns are stopped for a check: 1 email came back from an address that does not exist. We are checking and will resume.', action: 'Bounced addresses',
  },
  sending_stopped_complaint: {
    text: 'Campaigns are stopped for a check: {n} people marked a message as spam. We are checking and will resume.', textOne: 'Campaigns are stopped for a check: one person marked a message as spam. We are checking and will resume.', action: 'To subscribers',
  },
  broadcast_paused: { text: '{n} campaigns stopped partway and are waiting for you.', textOne: 'The campaign “{subject}” stopped and is waiting for you.', action: 'Take care of it' },
  files_waiting: { text: '{n} files added by an editor are waiting for your approval.', textOne: 'A file added by an editor is waiting for your approval.', action: 'Go to files' },
};

export const fileWaiting = {
  chip: 'Waiting for owner',
  owner: (name: string | null) => `${name === null ? 'An editor' : name} added this file. Until you approve it, it has no link and no request address, and nobody can get it.`,
  editor: 'The file is saved and waiting for the business owner. Once approved it will have a link and a request address, and you can add it to a campaign.',
  uploaded: 'The file is saved and waiting for the business owner’s approval.',
  link: 'Link for recipients with filtered internet',
  address: 'Request address by email',
  later: 'After the business owner approves',
  download: 'Download to check',
  approve: 'Approve file',
  approveTitle: 'Approve this file?',
  approveBody: 'It will get a link and a request address, and anyone who receives them can get the file. Make sure you know what is in it.',
  approved: 'File approved.',
  cancel: 'Cancel',
  failed: 'We couldn’t approve it. Try again.',
} as const;
