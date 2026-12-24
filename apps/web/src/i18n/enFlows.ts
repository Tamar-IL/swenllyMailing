/**
 * English twin of `heFlows.ts`. The recipes' names and descriptions are translated; the messages they write (and the note
 * that goes into the owner's alert email) are mail, and are the Hebrew ones.
 */
import { formatNumber, plural } from '../lib/format.ts';
import * as he from './heFlows.ts';
import type { Recipe } from './heFlows.ts';

const GONE = '(no longer exists)';
const q = (name: string | null): string => (name === null ? GONE : `“${name}”`);
const people = (n: number): string => plural(n, { one: '1 person', two: '2 people', many: '{n} people' });

const UNITS = {
  days: { one: '1 day', two: '2 days', many: '{n} days' },
  hours: { one: '1 hour', two: '2 hours', many: '{n} hours' },
  minutes: { one: '1 minute', two: '2 minutes', many: '{n} minutes' },
};
/** "After 1 day and 2 hours". */
export function afterDelay(days: number, hours: number, minutes: number): string {
  const parts = [days && plural(days, UNITS.days), hours && plural(hours, UNITS.hours), minutes && plural(minutes, UNITS.minutes)].filter((x): x is string => typeof x === 'string');
  const last = parts.at(-1)!;
  return `After ${parts.length === 1 ? last : `${parts.slice(0, -1).join(', ')} and ${last}`}`;
}

export const trigger = {
  any_file_requested: 'Someone asks for any file',
  fixed_date: 'A date you set arrives, for everyone on the list',
  yearly_date: 'A personal date arrives, every year',
  dateLabel: 'Date',
  timeLabel: 'Time',
  zone: 'Israel time.',
  dateNeeded: 'Choose a date and time that haven’t passed.',
  fieldLabel: 'Which date',
  noFields: 'Want to send birthday or anniversary wishes? First you need a date field for subscribers.', goFields: 'Go to my fields',
  sentenceAnyFile: 'When an active subscriber asks for any file',
  sentenceDate: (when: string | null): string => (when === null ? 'On the date you set' : `On ${when}, to everyone on the list`),
  sentenceYearly: (field: string | null): string => `Every year, on the date of ${q(field)}`,
  dateWho: (n: number | null): string => (n === null ? 'It goes to everyone on the list on that date, including people already subscribed today.'
    : `It goes to everyone on the list on that date, including people already subscribed today. Right now: ${people(n)}.`),
  yearlyWho: 'Each person gets the series once a year, at 9:00 in the morning of their date. People born on 29 February get it on the 28th when there is no such day.',
  datePast: 'The date you set has passed. Choose a new one.',
} as const;

export const step = {
  kinds: { message: 'Email', check: 'Condition', add_to_group: 'Add to group', remove_from_group: 'Remove from group', notify_owner: 'Alert you' } as Record<string, string>,
  kindHelp: {
    message: 'Write it here, design it later.', check: 'Ask a question and take a different path for yes and no.', add_to_group: 'The person joins the group you choose.',
    remove_from_group: 'The person leaves the group you choose. They stay on the list.', notify_owner: 'You get an email with the addresses of the people who reached this step. At most one email an hour.',
  } as Record<string, string>,
  add: 'Add step',
  addInPath: (path: string, question: string): string => `Add a step for those who answer ${path}: ${question}`,
  dialogTitle: 'New step',
  editTitle: 'Edit step',
  kindLegend: 'What happens in this step',
  added: 'Step added.',
  edit: 'Edit',
  remove: 'Remove',
  removeTitle: 'Remove step',
  removeConfirm: (what: string): string => `Remove the step “${what}”?`,
  removed: 'Step removed.',
  groupLabel: 'Which group',
  onlyPlain: 'You can only choose a group you manage by hand, not a smart group.',
  noteLabel: 'Note to yourself (optional)',
  noteHelp: 'It appears in the email you get. For example: worth a call.',
  placeLabel: 'Where the step goes',
  placeMain: 'For everyone',
  placeIn: (path: string, question: string): string => `Only if ${path}: ${question}`,
  placeAt: (path: string, question: string, when: string): string => `Only if ${path}: ${question} (${when})`,
  chooseGroup: 'Choose a group.',
  addTo: (group: string | null): string => `Add to group ${q(group)}`,
  removeFrom: (group: string | null): string => `Remove from group ${q(group)}`,
  notify: 'We email you an alert',
  noteIs: (note: string): string => `Your note: ${note}`,
} as const;

export const check = {
  legend: 'What to check',
  kinds: { file: 'Asked for a file', group: 'Is in a group', message: 'Got an email' } as Record<string, string>,
  fileLabel: 'Which file',
  anyFile: 'Any file',
  messageLabel: 'Which email',
  file: (name: string | null, any: boolean): string => (any ? 'Asked for any file?' : `Asked for the file ${q(name)}?`),
  group: (name: string | null): string => `In the group ${q(name)}?`,
  message: (subject: string | null): string => `Got the email ${q(subject)}?`,
  ofThisFlow: (n: number, subject: string): string => `Email ${n} here: ${subject}`,
  yes: 'Yes', no: 'No',
  pathYes: 'If yes', pathNo: 'If no',
  emptyPath: 'No step here. People just carry on.',
  rejoin: 'From here everyone carries on together',
  asked: 'We check once, when the time comes. Later changes don’t move a person to the other path.',
} as const;

export const flow = {
  title: 'Path',
  help: 'Every time is counted from the start, not from the previous step.',
  empty: 'The path is still empty. Add the first step.',
  locked: 'To change the path, pause the automation first.',
  start: 'Start',
  end: 'End of series',
  messageNumber: (n: number): string => `Email ${n}`,
  steps: (n: number): string => plural(n, { one: '1 step', two: '2 steps', many: '{n} steps' }),
  now: (n: number): string => `In progress: ${formatNumber(n)}`,
  finished: (n: number): string => `Reached the end: ${formatNumber(n)}`,
  leftAll: (n: number): string => `Stopped partway: ${formatNumber(n)}`,
  sent: (n: number): string => `Sent: ${formatNumber(n)}`,
  acted: (n: number): string => `Happened to: ${formatNumber(n)}`,
  answers: (yes: number, no: number): string => `Yes: ${formatNumber(yes)} · No: ${formatNumber(no)}`,
  upcoming: (n: number): string => `Waiting for their time: ${formatNumber(n)}`,
  waiting: (n: number): string => `About to go out: ${formatNumber(n)}`,
  waitingGroup: (n: number): string => `Waiting for the scheduled group campaign to go out: ${formatNumber(n)}`,
  skipped: (n: number): string => `Skipped because the time had passed: ${formatNumber(n)}`,
  stopped: (parts: string[]): string => `Stopped before this step: ${parts.join(', ')}`,
  why: {
    removed: (n: number): string => `${formatNumber(n)} removed from the list`,
    left_group: (n: number): string => `${formatNumber(n)} left the group`,
    file: (n: number): string => `${formatNumber(n)} asked for a file`,
    group: (n: number): string => `${formatNumber(n)} joined the group`,
  } as Record<string, (n: number) => string>,
  planLimited: 'Your plan’s email allowance is used up. People whose turn has come are waiting, and carry on when the allowance renews or you upgrade. An email more than 7 days late isn’t sent.',
} as const;

export const exits = {
  title: 'When to stop partway',
  always: 'Anyone removed from the list, always.',
  leftGroup: 'Anyone who leaves the group they started from.',
  file: (name: string | null, any: boolean): string => (any ? 'Anyone who asked for any file.' : `Anyone who asked for the file ${q(name)}.`),
  group: (name: string | null): string => `Anyone in the group ${q(name)}.`,
  change: 'Change',
  dialogHelp: 'People this happens to don’t get the rest, even if an email is already waiting to go. For someone who asked for a file before they started, the series carries on as usual.',
  add: 'Add a reason to stop',
  row: (n: number): string => `Reason ${n}`,
  kindLabel: 'When to stop',
  kinds: { file: 'They asked for a file', group: 'They joined a group' } as Record<string, string>,
  removeRow: (n: number): string => `Remove reason ${n}`,
  incomplete: 'Choose a group in every row, or remove the row.',
  none: 'No other reasons. The series stops only for people removed from the list.',
} as const;

const MONTHS = { one: '1 month', two: '2 months', many: '{n} months' };
const every = (n: number): string => (n === 12 ? 'year' : n === 24 ? '2 years' : n === 1 ? 'month' : plural(n, MONTHS));
const BACK: Record<string, string> = {
  subscribed: 'left the list and joined again', joined_group: 'left the group and joined it again', file_requested: 'asked for the file again', any_file_requested: 'asked for a file again',
};
export const repeat = {
  title: 'And people who come back?',
  is: (months: number | null, trigger: string): string => (months === null ? 'Each person goes through the series once only.'
    : `Someone who ${BACK[trigger] ?? 'came back'} goes through the series again, at most once every ${every(months)}.`),
  dateOnce: 'This group fills by date, and the same people return to it every year. Right now each gets the series only the first time. To greet them every year, choose “Again”.',
  legend: 'What happens when someone comes back',
  once: 'Once per person', onceHelp: 'Even if they come back, they don’t get the series again.',
  again: 'Again each time they come back', againHelp: (trigger: string): string => `That is, anyone who ${BACK[trigger] ?? 'came back'}.`,
  monthsLabel: 'At most once every',
  every,
  countedFrom: 'Counted from the day they started last time. Someone who comes back too early doesn’t get the series later either, until they come back again.',
  dateNote: 'For a group that fills by date, six months is a good choice: the greeting then goes out every year even when the date shifts a little.',
  dateMax: (max: number): string => `This group fills by date. So no one misses a year, choose at most once every ${every(max)}.`,
} as const;

export const trial = {
  open: 'Test run',
  title: 'Test run',
  intro: 'This is how the path looks for one person, with dates. Nothing is sent or saved.',
  whoLegend: 'For whom',
  madeUp: 'A sample person who hasn’t done anything yet',
  real: 'Someone on the list',
  find: 'Search by address',
  findHelp: 'Type at least two letters of the address.',
  noneFound: 'No one found.',
  more: (n: number): string => `${formatNumber(n)} more. Type more letters to narrow it down.`,
  chosen: (email: string): string => `Chosen: ${email}`,
  startLabel: 'When they start',
  answersLegend: 'What if',
  asIs: 'As things stand',
  answerYes: 'Assume yes',
  answerNo: 'Assume no',
  resultTitle: 'What will happen',
  starts: (when: string): string => `Start: ${when}`,
  result: {
    happens: { message: 'The email is sent', add_to_group: 'Joins the group', remove_from_group: 'Leaves the group', notify_owner: 'You get an alert', check: '' } as Record<string, string>,
    yes: 'Answer: yes', no: 'Answer: no',
    already: 'Already got this email, and won’t get it again', not_now: 'Can’t be sent to right now, for example because they haven’t confirmed yet or the address is blocked',
  },
  assumed: '(based on your choice)',
  rests: (when: string): string => `Sending waits until after Shabbat or the holiday: ${when}`,
  ends: 'End of series.',
  nothing: 'This path has no steps that would happen to them.',
  stopped: { removed: 'They aren’t on the active list, so they get nothing.', group: 'The series stops here: they are in a group that stops it.', file: 'The series stops here.', left_group: 'The series stops here.' } as Record<string, string>,
  failed: 'We couldn’t run the test. Try again.',
} as const;

export const activate = {
  what: 'What will happen, in order',
  problem: {
    group_unusable: 'The group is no longer available: it was archived, deleted or became a smart group. Choose another.',
    file_unusable: 'The file was deleted. Choose another file.',
    message_unusable: 'The email in the condition is no longer available. Choose another.',
  } as Record<string, string>,
  loop: (through: string[]): string => (through.length === 0
    ? 'The path changes who is in the group it starts from, so people would go round in circles. Change the group or its conditions.'
    : `The path moves people to the automation ${through.map((x) => `“${x}”`).join(', and from there to ')}, which sends them back here. So they don’t go round in circles, change a group or pause it.`),
  noSteps: 'Add at least one email or action.',
} as const;

export const errors: Record<string, string> = {
  automation_date_invalid: 'Choose a date and time, up to a year ahead.',
  automation_date_past: 'That date has already passed.',
  automation_field_not_found: 'The date field no longer exists. Choose another.',
  automation_exit_invalid: 'One of the reasons to stop isn’t complete.',
  automation_exit_is_start: 'You can’t stop because of the group the series starts from.',
  automation_repeat_invalid: 'Choose how often someone can go through the series again. For a group that fills by date it must be less than a year.',
  automation_exits_limit: 'Up to 5 reasons to stop.',
  automation_step_invalid: 'Choose what happens in this step.',
  automation_flow_limit: 'Up to 30 steps in an automation.',
  automation_place_invalid: 'Choose where the step goes on the path.',
  automation_check_in_path: 'You can’t put a condition inside a condition. Add it after the paths join.',
  automation_delay_order: 'A step inside a condition can’t happen before the condition. Change its time.',
  automation_note_invalid: 'The note is too long. Up to 200 characters.',
  automation_action_group_invalid: 'Choose a group you manage by hand. A smart group or an archived group won’t do here.',
  automation_message_not_found: 'Choose an email from this path, or a campaign already sent.',
  automation_condition_invalid: 'Choose what to check.',
  automation_check_has_steps: 'There are steps inside the condition. Remove or move them first.',
  automation_step_in_condition: 'Another condition checks whether this email was received. Change the condition first.',
  automation_still_sending: 'An email from here is still on its way to someone, so it can’t be removed now. Try again later.',
  subscriber_not_found: 'This person is no longer on the list.',
};

export type { RecipeStep, Recipe } from './heFlows.ts';

const WORDS: Record<string, { name: string; body: string }> = {
  welcome: { name: 'Welcome', body: 'Two emails for new subscribers: after 3 days and after a week. A first welcome email goes out anyway with the sign-up confirmation, and you can change it in Settings.' },
  acquaint: { name: 'Get to know by interest', body: 'After a week we check whether the new subscriber asked for a file. Those who did get a follow-up, and those who didn’t get a reminder that there are files.' },
  file: { name: 'File request follow-up', body: 'Two emails for someone who asked for a particular file: after a day and after 5 days.' },
  interested: { name: 'New lead', body: 'Someone asked for a file? You get an alert so you can call, and two days later they get an email offering help.' },
  group: { name: 'Group series', body: 'Two emails for people who join a group: at once and after 4 days.' },
  reminders: { name: 'Reminders until they ask', body: 'Three reminders to group members over ten days. Anyone who asks for a file stops getting them at once.' },
  date: { name: 'Email on a date you set', body: 'A thank-you email to the whole list on the date you choose, and a week later an invitation to write to you. Good for a holiday, an anniversary or the end of a season.' },
  halfyear: { name: 'Six months together', body: 'One email, six months after joining: thank you, and a question whether the emails are useful.' },
  yearly: { name: 'Yearly personal greeting', body: 'A greeting to each person on their date, every year. For example a birthday or anniversary.' },
};

export const RECIPES: readonly Recipe[] = he.RECIPES.map((r) => {
  const w = WORDS[r.key];
  return w ? { ...r, name: w.name, title: w.name, body: w.body } : r;
});
