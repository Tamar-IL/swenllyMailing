/** English twin of `heForms.ts`. What a reader of the form reads stays Hebrew; the owner's words about it are English. */
import * as he from './heForms.ts';
import { formatNumber as num } from '../lib/format.ts';

const count = (n: number, one: string, many: (n: string) => string): string => (n === 1 ? one : many(num(n)));
const requests = (n: number): string => (n === 0 ? 'No sign-ups yet' : count(n, '1 sign-up', (x) => `${x} sign-ups`));

export const nav = { forms: 'Forms' };

export const status: Record<'draft' | 'active' | 'paused' | 'archived', { word: string; meaning: string }> = {
  draft: { word: 'Draft', meaning: 'Not published yet. Only you can see it.' },
  active: { word: 'Open', meaning: 'People can sign up with it now.' },
  paused: { word: 'Paused', meaning: 'Anyone who opens the form sees that sign-up is closed for now.' },
  archived: { word: 'Archived', meaning: 'The page is closed. Sign-ups and confirmations are kept.' },
};

export const selfPaused = {
  reason: {
    few_answers: 'The form closed itself because almost nobody answered the confirmation emails.', declines: 'The form closed itself because several people answered that they had not asked to sign up.',
    bounces: 'The form closed itself because many of the addresses typed in do not exist.', complaints: 'The form closed itself because people marked the confirmation email as spam.',
  } as Record<string, string>,
  what: 'This usually means somebody filled the form with other people’s addresses. Check where the link is posted, then you can open the form again. Joining by email keeps working.',
};
export const fromForm = { mark: 'Typed into a form', why: 'Anything marked “Typed into a form” was typed on the sign-up page, possibly not by the person. Once you change it, the mark goes away.' };

export const kinds: typeof he.kinds = {
  page: { name: 'Its own page', about: 'A link and a QR code. No website needed.' },
  embedded: { name: 'Inside a page', about: 'Stands in a fixed place on a page you choose.' },
  popup: { name: 'Pop-up', about: 'Opens in the middle of the screen, over the page.' },
  corner: { name: 'Corner card', about: 'Slides into a corner while people keep reading.' },
  bar: { name: 'Bar', about: 'A thin strip at the top or bottom.' },
};
export const uses: typeof he.uses = { general: 'General', shop: 'Shop and offers', letter: 'Newsletter', event: 'Event', service: 'Services' };

export const list = {
  title: 'Sign-up forms',
  lead: 'A small page for anyone with internet access: on your site, on WhatsApp or as a QR code. Someone with email only signs up as usual, with an empty email to your sign-up address, which appears on every form too.',
  create: 'New form',
  kit: 'Email sign-up kit',
  emptyTitle: 'No forms yet',
  emptyBody: 'Pick a ready design, change a few words and publish. Everyone who signs up confirms by email before joining your list.',
  current: (n: number) => `Your forms (${num(n)})`, archive: (n: number) => `Archive (${num(n)})`, which: 'Which forms to show',
  emptyArchive: 'The archive is empty', noCurrent: 'All your forms are in the archive',
  requests, confirmed: 'Confirmed and joined', waiting: 'Waiting', total: 'Signed up',
  last: (when: string) => `Last sign-up ${when}`,
  unpublished: 'There are changes that are not published yet',
  attention: { group_gone: 'A group this form adds people to was deleted or archived', field_gone: 'A field this form asks about was deleted' } as Record<string, string>,
  limit: (max: number) => `You’ve reached ${num(max)} forms. Delete one you no longer need to create another.`,
  note: 'We count sign-ups, not page visits. Forms do not track who opened them.',
  preview: (name: string) => `Small preview of ${name}`,
  ownerOnly: 'Only the account owner can create and change forms.',
};

export const action = {
  edit: 'Edit', share: 'Share', people: 'Who signed up', view: 'View', rename: 'Rename', duplicate: 'Duplicate', pause: 'Pause', resume: 'Open again', archive: 'Archive', restore: 'Restore', remove: 'Delete',
  of: (what: string, name: string) => `${what}: ${name}`, more: (name: string) => `More actions: ${name}`,
};
export const done = {
  duplicated: (name: string) => `Copy created: ${name}. It stays a draft until you publish it.`,
  pause: 'The form is paused. Anyone who opens it sees that sign-up is closed for now.', resume: 'The form is open again.', archive: 'The form was archived and its page is closed.',
  restore: 'The form is back from the archive. It stays closed until you open it.', removed: 'The form was deleted.', renamed: 'Name saved.', published: 'The form is published. You can share it.', updated: 'Changes published.',
  updatedSite: 'Changes published. Your site still shows the version you pasted: check the Share tab to see if you need to paste again.',
};

export const create = {
  title: 'New form', pick: 'Choose a design to start from', pickHelp: 'You can change every word and colour later.',
  name: 'Form name', nameHelp: 'Only you see it. For example: the website form.', go: 'Create and edit', cancel: 'Cancel', failed: 'We couldn’t load the designs.',
  kinds: 'Filter by place', uses: 'Filter by use', all: 'All', anyUse: 'Any use', none: 'No design like that. Try another use.', found: (n: number) => count(n, '1 design', (x) => `${x} designs`),
};
export const dialog = {
  cancel: 'Cancel', save: 'Save',
  renameTitle: 'Rename the form',
  removeTitle: (name: string) => `Delete “${name}”?`,
  removeBody: 'The page closes for good, and links and codes you already handed out will stop working.',
  removeKept: (n: number) => (n === 0 ? 'Nobody has joined through this form yet.' : count(n, 'The person who joined through it stays on your list, with their confirmation.', (x) => `The ${x} people who joined through it stay on your list, with their confirmations.`)),
  removeWaiting: (n: number) => count(n, '1 person has not answered the confirmation email yet. They can still confirm after you delete the form, and will join your list without the form’s groups.', (x) => `${x} people have not answered the confirmation email yet. They can still confirm after you delete the form, and will join your list without the form’s groups.`),
  removeGo: 'Delete for good', archiveInstead: 'Only want to close it? Archive it instead; you can restore it from there.',
};

export const page = {
  back: 'Back to forms', notFound: 'Form not found. It may have been deleted.',
  tabs: { edit: 'Edit', share: 'Share', people: 'Who signed up' }, tabsLabel: 'Parts of the form',
};

export const editor = {
  publish: 'Publish form', publishChanges: 'Publish changes', upToDate: 'Everything is published',
  saving: 'Saving…', saved: 'Saved', savedLive: 'Saved. The changes are not published yet.', failed: 'Not saved. Trying again…',
  conflict: 'This form was changed in another window. Reload it to continue.', reload: 'Reload',
  missing: { title: 'The title is missing', button: 'The button has no words', consent: 'The consent sentence is missing or too short', thanksTitle: 'The title after sending is missing', fields: 'A field has no question', choice: 'The topic choice is unfinished', screens: 'You haven’t ticked computer or phone', dates: 'The end date is before the start date', choiceNone: 'Tick at least one topic' } as Record<string, string>,
  missingLead: 'Before publishing:',
  archived: 'This form is archived. Restore it to publish changes.',
  place: {
    legend: 'Where it appears', kind: 'Type of form', pageToo: 'Every form also has a page of its own, with a link.', needsCode: 'Copy the code for your site from the Share tab after publishing.',
    side: 'Which side', sides: { right: 'Right', left: 'Left' }, edge: 'Where the bar goes', edges: { top: 'Top', bottom: 'Bottom' },
    rules: 'When it opens, and for whom', when: 'When', whenHelp: 'Whichever happens first opens it.', after: 'After time on the page', seconds: 'How many seconds', scroll: 'After scrolling', percent: 'How much of the page (percent)',
    leave: 'When the visitor is about to leave', leaveHelp: 'On a computer: when the mouse leaves through the top of the window. On a phone: when scrolling back up quickly.',
    never: 'The form will open only from a link or button on your site.', link: 'Either way, a link or button on your site that points to the form’s address opens it at once.',
    again: 'Someone who already saw it', agains: { always: 'Sees it again on every page', visit: 'Sees it again next visit', days: 'Sees it again after some days', once: 'Doesn’t see it again' }, days: 'How many days',
    againHelp: 'Anyone who sent the form doesn’t see it again. This is kept only in the visitor’s own browser and never reaches us.',
    screens: 'On which screens', computer: 'Computer', phone: 'Phone',
    addresses: 'On which pages', only: 'Only on addresses containing', not: 'Not on addresses containing', addressesHelp: 'Part of the address is enough, for example /blog. One per line. Empty: the whole site.', notHelp: 'For example /checkout, so it doesn’t interrupt a purchase.',
    addressesMany: (max: number) => `Up to ${num(max)} lines.`, addressLong: (max: number) => `One line is too long. Up to ${num(max)} characters.`, addressHash: 'A page can’t be chosen by what comes after the # sign. Remove the sign and everything after it.',
    dates: 'Between which dates', from: 'From', until: 'Until (inclusive)', datesHelp: 'Israel time. Empty: no limit. The dates only decide when the form opens by itself. A link, a button and the form’s own page keep taking sign-ups. To close sign-up, pause the form.', number: (min: number, max: number) => `Enter a number from ${num(min)} to ${num(max)}.`,
  },
  text: { legend: 'What it says', title: 'Title', intro: 'Short text', introHelp: 'Why join, and what they will get.', button: 'Button words' },
  ask: {
    legend: 'What you ask', email: 'Email address', always: 'Always', emailNote: 'The less you ask, the more people sign up. Answers only fill in details you don’t have, and never change details already on file.',
    label: (what: string) => `The question as it appears on the form (${what})`, name: 'Name', required: 'Required', requiredOf: (what: string) => `Required: ${what}`,
    up: (what: string) => `Move ${what} up`, down: (what: string) => `Move ${what} down`, remove: (what: string) => `Remove ${what}`,
    add: 'Add a question', addName: 'Name', addField: 'New field…', none: 'All your fields are already on the form.', gone: 'Deleted field', full: (max: number) => `Up to ${num(max)} questions per form.`,
  },
  groups: {
    legend: 'Where they join', lead: 'Everyone who confirms joins your list. You can also add them to groups:', none: 'No groups yet.', make: 'Create a group', gone: 'Deleted or archived group', remove: 'Remove',
    choice: 'Let people choose what they receive', choiceHelp: 'Each option is a group. Whoever ticks it joins that group.', choiceLabel: 'The question', choiceDefault: he.editor.groups.choiceDefault, optionLabel: (group: string) => `What to call it on the form (${group})`, addOption: 'Add an option',
  },
  consent: { legend: 'Consent', text: 'Consent sentence', help: 'The sentence also appears in the confirmation email and is stored word for word with every confirmation. It is your proof. Keep the Hebrew words for “advertising material” in it if you will send offers.', tick: 'The person ticks the box to agree', tickHelp: 'Without the box, the sentence appears above the button.',
    always: 'A confirmation email is always sent, and only people who reply “כן” join. That way nobody can sign up someone else.' },
  after: { legend: 'After sending', title: 'Title after sending', text: 'Text after sending', help: 'Remind them to open the email and reply “כן”.' },
  look: {
    legend: 'Design', layout: 'Layout', layouts: { card: 'Card', band: 'Colour band', plain: 'Plain', split: 'Two parts', bold: 'Full colour', framed: 'Framed', minimal: 'Thin line', soft: 'Soft tint', dark: 'Dark' },
    corners: 'Corners', cornerNames: { soft: 'Slightly rounded', square: 'Square', round: 'Round' }, align: 'Title alignment', aligns: { start: 'To the side', center: 'Centred' },
    picture: 'Picture beside the form', pictureHelp: 'From your own pictures. It appears on the form’s page, and in a pop-up if it is small enough to fit inside the code.',
    brand: 'Your business look', brandHelp: 'The colours, font and logo you chose in settings. Change them there and the form changes too.', brandLink: 'Brand settings',
    source: 'Colours', own: 'Colours for this form', logo: 'Show the logo', noLogo: 'No logo yet.', big: 'Large text', bigHelp: 'For a tablet at the counter, or an older audience.',
  },
  preview: { title: 'Preview', widths: 'Width', computer: 'Computer', phone: 'Phone', views: 'What to show', form: 'The form', site: 'On a site', page: 'On its own page', thanks: 'After sending', frame: 'The form as it will look', stale: 'The preview updates after saving.', siteNote: 'A drawing of a sample site. On yours, your own page will be around the form.' },
  loading: 'Loading…', loadFailed: 'We couldn’t load the form.',
};

export const share = {
  draft: 'To share the form, publish it first.', goEdit: 'Edit and publish',
  paused: 'The form is paused. The link works, and anyone who opens it sees that sign-up is closed for now.', archived: 'The form is archived and its link is closed.',
  link: 'Link to the form', linkHelp: 'A light page, with no outside images and no tracking.', copy: 'Copy link', copied: 'Copied.', open: 'Open the form', newTab: '(opens in a new tab)',
  tryIt: (mail: string) => `Want to try it? Sign up with your own address, ${mail}. That sign-up is not counted.`,
  qr: 'QR code', qrHelp: 'For a shop sign, a leaflet or packaging. Scanning it opens the form.', qrAlt: (url: string) => `QR code for ${url}`, download: 'Download code',
  texts: 'Ready-made texts (in Hebrew, for your readers)', whatsapp: 'For a WhatsApp message', print: 'For an ad or a sign',
  whatsappText: he.share.whatsappText,
  printText: he.share.printText,
  copyText: (what: string) => `Copy: ${what}`,
  site: 'On your website', siteHelp: 'Paste the code where the form should appear.', siteAfter: 'After sending, the person moves to our page, confirms with one click and gets a confirmation email.',
  siteAppears: 'Paste the code once, in the place meant for code on the whole site (before the end of the page, </body>). Don’t paste it into a code box on a single page: some site builders show such a box inside a frame, and the form would be stuck in it.',
  siteStands: 'The code stands on its own and loads nothing from us. So a change to the form does not reach your site by itself: after every published change, copy and paste it again.',
  copiedSame: (when: string) => `This is the same code you copied on ${when}. If you pasted it, there’s no need to paste again.`,
  copiedOld: (when: string) => `The form has changed since you copied the code on ${when}. If you pasted it, your site still shows the previous version. Copy the code and paste it in its place.`,
  notPublished: 'There are changes that are not published yet, and they are not in this code.',
  leftOut: { logo: 'The logo is too large for the code, so it appears only on the form’s own page.', picture: 'The picture is too large for the code, so it appears only on the form’s own page.' } as Record<'logo' | 'picture', string>,
  byButton: 'Open it from a button', byButtonHelp: 'Any link or button on your site that points to the form’s address opens it in place. You can also copy a ready link:', byButtonCopy: 'Copy ready link',
  good: 'Good to know', goodPause: 'Pausing the form doesn’t remove it from your site: it keeps appearing, and anyone who sends it sees that sign-up is closed. To stop it appearing, delete the code from your site.',
  goodCount: 'We don’t know how many people saw the form on your site, because it sends us nothing until someone signs up. Sign-ups are counted as usual.',
  goodAgain: 'Closed it and want to see it again? Open your site in a private window.',
  builder: 'For whoever builds the site', builderNone: 'The code sets no cookies. It only remembers, in the visitor’s browser, when the form appeared.', builderCsp: 'If your site has a Content-Security-Policy, add to it:', builderPicture: 'And for the picture inside the code:', code: 'Website code', copyCode: 'Copy code', failed: 'We couldn’t load the sharing options.',
};

export const people = {
  empty: 'Nobody has signed up with this form yet', emptyBody: 'Share the link, and whoever signs up will appear here.', emptyFilter: 'Nobody here right now',
  filters: { all: 'Everyone', waiting: 'Waiting', confirmed: 'Joined', declined: 'Said no' }, filtersLabel: 'Filter by status',
  columns: { who: 'Who', state: 'Status', at: 'Signed up', decided: 'Answered' },
  state: { waiting: 'Waiting for email confirmation', confirmed: 'Joined', declined: 'Asked not to be contacted' } as Record<string, string>,
  waitsForMailing: 'Will join the group after the campaign scheduled to it',
  more: 'Load more', moreFailed: 'We couldn’t load more. Try again.', caption: 'Who signed up with this form',
  expired: (n: number) => count(n, '1 person did not answer the confirmation email, and their details were deleted.', (x) => `${x} people did not answer the confirmation email, and their details were deleted.`),
  existing: (n: number) => count(n, '1 sign-up was by someone already on the list. It is not counted.', (x) => `${x} sign-ups were by people already on the list. They are not counted.`),
  notSent: (n: number) => count(n, 'No confirmation email was sent for 1 sign-up', (x) => `No confirmation email was sent for ${x} sign-ups`) + ', because the address is blocked, inactive, removed on request, or we have already written to it.',
  waitingNote: 'People who are waiting get no campaigns until they reply “כן”. If they don’t reply, the request is deleted by itself.',
};

export const kitLink = { title: 'Does your audience also have internet access?', body: 'You can add a sign-up form: a link, a QR code or code for your site.', go: 'Go to sign-up forms' };

export const rules = {
  kind: 'Joined through a form', label: 'Form', any: 'Any form', gone: 'The form you chose was deleted. Choose another.',
  ops: { joined: 'Joined through the form', not_joined: 'Did not join through the form' },
  describe: (op: 'joined' | 'not_joined', name: string | null) => (name === null
    ? (op === 'joined' ? 'Joined through a sign-up form' : 'Did not join through a sign-up form')
    : `${op === 'joined' ? 'Joined' : 'Did not join'} through ${name === '' ? 'a deleted form' : `the form “${name}”`}`),
};

export const certificate = { requestedBy: 'How they signed up', byForm: 'With a sign-up form, and confirmed by email', address: 'Address typed in', text: 'What the form and the confirmation email said' };

export const errors: Record<string, string> = {
  form_name_required: 'Give the form a name.', form_name_taken: 'You already have a form with this name. Choose another.', form_changed_elsewhere: 'This form was changed in another window. Reload it to continue.',
  form_incomplete: 'Some details are missing before you can publish.', group_gone: 'A group you chose was deleted or archived. Remove it and try again.', field_gone: 'A field the form asks about was deleted. Remove it and try again.',
  form_archived: 'This form is archived. Restore it first.', form_limit: 'You’ve reached the maximum number of forms. Delete one you no longer need.', form_text_too_long: 'The text is too long.', form_status_unchanged: 'The form’s status has already changed. Reload the page.', form_not_published: 'To share the form, publish it first.',
  owner_only: 'Only the account owner can do this.', form_in_use: 'An automation starts from this form, so it can’t be deleted. Change or delete the automation first, or archive the form.',
};
export const saveFailed = 'We couldn’t save. Try again.';

/** The ready designs in the gallery: their names and what each is for. Their page text is for readers and stays Hebrew. */
export const designs: typeof he.designs = {
  simple: { name: 'Short and simple', about: 'An email address and a button. The quickest to fill in.' },
  sale: { name: 'Sales and discounts', about: 'For a shop that tells its customers first.' },
  weekly: { name: 'Weekly letter', about: 'For a bulletin, a class or a regular column.' },
  arrivals: { name: 'New arrivals', about: 'An update when new stock comes in.' },
  event: { name: 'Events and meetups', about: 'For lectures, workshops and sale days.' },
  counter: { name: 'At the counter', about: 'Large letters, for a tablet or a scan code in the shop.' },
  panel: { name: 'Colour panel', about: 'The title beside the form. For a business with a story to tell.' },
  lesson: { name: 'Class or series', about: 'A frame with a centred title. For classes and series.' },
  invitation: { name: 'Invitation', about: 'Dark ground and book letters. For an evening, a conference or a launch.' },
  fullcolour: { name: 'Full colour', about: 'A page in one strong colour with a big button. For a shop that wants to stand out.' },
  clean: { name: 'Almost empty', about: 'Only the words and the button, on white.' },
  service: { name: 'Services', about: 'A soft ground. For care, advice and repairs.' },
  article: { name: 'After an article', about: 'Sits inside a text. For whoever read to the end.' },
  sidebar: { name: 'Side column', about: 'Narrow, with a line on top. For the column beside the content.' },
  columns: { name: 'Two columns', about: 'Wide: the title on one side, the form on the other.' },
  footer: { name: 'Site footer', about: 'Dark, for the end of every page.' },
  quietline: { name: 'Quiet line', about: 'No frame and no ground. For a clean site.' },
  welcome: { name: 'Welcome', about: 'A window in the middle, a few seconds after they arrive.' },
  gift: { name: 'A gift for joining', about: 'A window in full colour. For whoever gives something to start with.' },
  leaving: { name: 'Before they go', about: 'Appears when the visitor is about to leave the site.' },
  catalogue: { name: 'Catalogue', about: 'A wide window with room for a picture of yours.' },
  reader: { name: 'Regular readers', about: 'A framed window, after they have read much of the page.' },
  register: { name: 'Event list', about: 'Opens only from a button or link on the site.' },
  quietwindow: { name: 'Quiet window', about: 'White and simple, once for each visitor.' },
  cornernote: { name: 'Corner note', about: 'Small and soft, does not cover the page.' },
  cornersale: { name: 'Corner sale', about: 'A coloured title, after a little scrolling.' },
  cornerhelp: { name: 'Corner advice', about: 'Dark and rounded. For professionals.' },
  cornernews: { name: 'Corner news', about: 'A line of colour and straight edges. For a bulletin or a content site.' },
  topbar: { name: 'Sale bar', about: 'A bar in full colour at the top of the screen.' },
  bottombar: { name: 'Bottom bar', about: 'Soft and low, stays while they read.' },
  countbar: { name: 'Until the event', about: 'A dark bar, with first and last days.' },
  whitebar: { name: 'White bar', about: 'A thin line and few words.' },
};
