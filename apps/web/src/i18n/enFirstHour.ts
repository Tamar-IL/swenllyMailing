/** English twin of `heFirstHour.ts`. `by` is the same promise, written once here. */
import { formatNumber } from '../lib/format.ts';

const by = 'by the end of the next business day';
const why = 'The Swenlly team checks every new account once, before its first send. This keeps every customer’s mail reaching inboxes.';

export const approval = {
  by,
  title: 'Your list is saved and waiting for account approval',
  counts: (n: number, m: number) => `${n === 1 ? '1 address is ready' : `${formatNumber(n)} addresses are ready`}${m > 0 ? `, ${formatNumber(m)} not added` : ''}.`,
  who: `${why} The check is finished ${by}.`,
  then: 'You do not need to do anything. As soon as we approve, the invitations you approved go out by themselves and we email you. Until then nobody on the list gets anything.',
  asked: (when: string) => `You approved this import on ${when}.`,
  banner: (n: number) => `${n === 1 ? '1 address is' : `${formatNumber(n)} addresses are`} waiting for account approval. Our team checks ${by}, and the invitations then go out by themselves.`,
  setup: (n: number) => `${formatNumber(n)} saved · waiting for account approval, ${by}`,
  setupYours: (n: number, when: string) => `${formatNumber(n)} saved until ${when} · no invitations sent yet`,
  broadcast: `${why} The check is finished ${by}. We will email you when we approve, and you can then send from here. Your draft is saved.`,
  manual: `${why} The check is finished ${by}, and we will email you.`,
} as const;

const hours = (n: number) => (n === 1 ? 'an hour' : `${formatNumber(n)} hours`);
const invites = (n: number) => (n === 1 ? '1 invitation goes' : `${formatNumber(n)} invitations go`);
export const pace = {
  before: (first: number, later: number, after: number) =>
    `First, ${invites(first)} out. ${later === 1 ? 'The last one goes out' : `The other ${formatNumber(later)} start going out`} ${hours(after)} later. This shows that the addresses are right and that people know you, before you write to everyone.`,
  next: (n: number, when: string) => `${n === 1 ? '1 invitation has not gone out yet. It goes out' : `${formatNumber(n)} invitations have not gone out yet. The next goes out`} on ${when}. This shows that the first ones arrived and nobody objects, before you write to everyone.`,
  late: (n: number) => `${n === 1 ? '1 invitation has' : `${formatNumber(n)} invitations have`} not gone out yet. Expect that in the next few minutes.`,
  sending: 'We started sending invitations.',
  notInvitedLabel: 'Not invited yet',
  chip: 'Not invited yet',
  chipMeaning: 'Added by an import. The email asking them to confirm has not gone out yet. They get no campaigns.',
  due: (when: string) => `Invitation goes out on ${when}`,
  overdue: 'Invitation has not gone out yet',
  tile: (n: number) => `${n === 1 ? '1 of them has' : `${formatNumber(n)} of them have`} not been invited yet.`,
} as const;

export const handover = {
  ready: 'Ready for the owner’s approval',
  readyBusy: 'The campaign is still being saved.',
  help: 'Only an owner can send. They get a notification and an email, and can check and send it.',
  readyDone: 'Handed over for approval. The owner has been notified.',
  waiting: (when: string) => `This campaign has been waiting for the owner’s approval since ${when}.`,
  waitingChange: 'You can still fix it. After a change, mark it as ready again.',
  forOwner: (who: string) => (who === '' ? 'This campaign is ready and waiting for your approval.' : `${who} finished this campaign. It is waiting for your approval.`),
  review: 'Check and send',
  giveBack: 'Give it back',
  giveBackTitle: 'Give the campaign back for changes?',
  note: 'What needs fixing',
  noteHelp: 'Optional. The person who prepared the campaign sees the note here and by email.',
  confirm: 'Give it back',
  cancel: 'Cancel',
  givenBack: 'The campaign was given back.',
  returned: (who: string) => (who === '' ? 'This campaign came back for changes.' : `${who} gave this campaign back for changes.`),
  chip: 'Waiting for approval',
  chipReturned: 'Needs changes',
  step: 'Ready to hand over',
  stepName: 'Approval',
  cards: {
    drafts_ready: { text: '{n} campaigns are ready and waiting for your approval.', textOne: 'The campaign “{subject}” is ready and waiting for your approval.', action: 'Check it' },
    drafts_returned: { text: '{n} campaigns came back for changes.', textOne: 'The campaign “{subject}” came back for changes.', action: 'Fix it' },
  },
  errors: { content_changed: 'The campaign has changed since. Check it and mark it again.', draft_unfinished: 'A subject or content is missing, or part of the campaign is unfinished.', not_ready: 'The campaign is no longer waiting for approval.', other: 'That did not work. Try again.' },
} as const;

export const senderAsk = {
  title: 'How will readers know who wrote to them?',
  about: 'By law, every campaign says at the bottom who sent it and how to get in touch. Write it once and it is added for you.',
  label: 'Name, address and a way to contact you',
  example: 'For example: Home Bakery, 5 HaEla St, Bnei Brak, 03-0000000',
  save: 'Save',
  saved: 'The sender details are saved.',
  ready: 'The sender details at the bottom of your campaigns are ready',
  failed: 'We couldn’t save it. Check that the line has no link, and try again.',
} as const;
