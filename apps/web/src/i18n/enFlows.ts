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
/** "1 day and 2 hours". */
export function duration(days: number, hours: number, minutes: number): string {
  const parts = [days && plural(days, UNITS.days), hours && plural(hours, UNITS.hours), minutes && plural(minutes, UNITS.minutes)].filter((x): x is string => typeof x === 'string');
  const last = parts.at(-1)!;
  return parts.length === 1 ? last : `${parts.slice(0, -1).join(', ')} and ${last}`;
}
/** "After 1 day and 2 hours". */
export const afterDelay = (days: number, hours: number, minutes: number): string => `After ${duration(days, hours, minutes)}`;
const fromStart = (time: string | null): string => (time === null ? 'right at the start' : `${time} after the start`);

const days = (n: number): string => plural(n, UNITS.days);
export const trigger = {
  left_group: 'Leaves a group',
  field_set: 'A subscriber’s detail is filled in or changes',
  form_confirmed: 'Confirms joining through a particular form',
  date_offset: 'Days before a personal date, or after it',
  quiet: 'We haven’t heard from them for a while',
  sections: { people: 'Joining and leaving', details: 'Files and details', dates: 'Dates and time' },
  valueLabel: 'To which value (optional)',
  valueHelp: 'Empty means any new value. Deleting the detail starts nothing.',
  anyFieldLabel: 'Which detail',
  noAnyFields: 'You have no fields of your own yet.',
  formLabel: 'Which form',
  noForms: 'No forms yet.', goForms: 'Go to sign-up forms',
  daysLabel: 'How many days',
  sideLabel: 'Before the date or after it',
  sides: { before: 'Days before the date', on: 'On the day itself', after: 'Days after the date' } as Record<string, string>,
  quietLabel: 'After how many days without a sign',
  daysNeeded: (min: number, max: number): string => `Enter a number of days, from ${formatNumber(min)} to ${formatNumber(max)}.`,
  sentenceLeft: (group: string | null): string => `When someone leaves the group ${q(group)}`,
  sentenceField: (field: string | null, value: string | null): string => (value === null ? `When the detail ${q(field)} is filled in or changes` : `When the detail ${q(field)} is set to “${value}”`),
  sentenceForm: (form: string | null): string => `When someone confirms joining through the form ${q(form)}`,
  sentenceOffset: (field: string | null, n: number): string => (n === 0 ? `On the date of ${q(field)}` : `${days(Math.abs(n))} ${n < 0 ? 'before' : 'after'} ${q(field)}`),
  sentenceQuiet: (n: number): string => `When ${days(n)} ${n === 1 ? 'passes' : 'pass'} without a sign of life`,
  leftWho: 'Both people you took out and people who left by themselves. Someone who stopped the topic of the group gets no emails from here, but an alert to you still goes out.',
  fieldWho: 'It doesn’t matter how the detail changed: a form, an import, by hand or a step of another automation. Saving the same value again doesn’t count.',
  formOwner: 'Only an owner can choose which form.',
  formWho: 'Also people who were already on the list and confirmed again through this form.',
  offsetWho: 'Also people on the list today, if their day hasn’t passed yet. It starts at 9:00 in the morning, once for each date. If a person’s date changes, we count from the new one. But once an email has gone to them, moving the date by less than a week (or less than the number of days you set, if that is more, and three weeks at most) starts nothing again.',
  offsetRest: 'Sending waits on Shabbat and holidays, so an email set for a day before the date can also go out after it. Leave a few days to spare.',
  quietWho: 'A sign of life is a file request, joining, or an email to your system address. An automatic reply doesn’t count. Replies people write to your own mailbox aren’t seen here, and we don’t track who opens emails.',
  quietNew: 'Only people who reach this number of days after you turn it on. Anyone already quiet for longer today gets nothing.',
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
  kinds: { message: 'Email', check: 'Condition', add_to_group: 'Add to group', remove_from_group: 'Remove from group', move_to_group: 'Move between groups',
    set_field: 'Fill in a detail', clear_field: 'Clear a detail', notify_owner: 'Alert you' } as Record<string, string>,
  kindHelp: {
    message: 'Write it here, design it later.', check: 'Ask a question and take a different path for yes and no.', add_to_group: 'The person joins the group you choose, and stays in the groups they are already in.',
    move_to_group: 'The person leaves one group and joins another.', set_field: 'Writes a value in one of your fields.', clear_field: 'Deletes the value from one of your fields.',
    remove_from_group: 'The person leaves the group you choose. They stay on the list.', notify_owner: 'You get an email with the addresses of the people who reached this step. At most one email an hour.',
  } as Record<string, string>,
  add: 'Add step',
  addInPath: (path: string, question: string): string => `Add a step for those who answer ${path}: ${question}`,
  dialogTitle: 'New step',
  editTitle: 'Edit step',
  kindLegend: 'What happens in this step',
  added: 'Step added.',
  duplicate: 'Duplicate', duplicated: 'Step duplicated. Set how long to wait before it.',
  duplicatedWay: 'Condition duplicated with everything inside it. Set how long to wait before it.',
  broken: { group: 'The group was archived, deleted or made smart. Choose another group.', file: 'The file no longer exists. Choose another file.', field: 'The field no longer exists. Choose another field.', message: 'The email no longer exists. Choose another email.' } as Record<string, string>,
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
  fromLabel: 'From which group', toLabel: 'To which group',
  sameGroup: 'Choose two different groups.',
  fieldLabel: 'Which detail', valueLabel: 'Which value to write', chooseField: 'Choose a detail.', needValue: 'Write a value.',
  moveTo: (from: string | null, to: string | null): string => `Move from group ${q(from)} to group ${q(to)}`,
  setTo: (field: string | null, value: string): string => `${field === null ? GONE : field}: write “${value}”`,
  clearOf: (field: string | null): string => `Clear the detail ${q(field)}`,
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

export const map = {
  viewLabel: 'How to show the path', asMap: 'Map', asList: 'List',
  label: 'Map of the path. You can scroll in every direction.',
  help: 'Click a step to edit it, or a plus to add a step in that place.',
  watch: 'Click a step to see its details.',
  zoomIn: 'Zoom in', zoomOut: 'Zoom out', fit: 'Fit to screen', zoom: (percent: number): string => `${percent}%`,
  wait: (time: string): string => `Wait ${time}`,
  sinceCheck: (time: string): string => `${time} since the condition`,
  waitEdit: (what: string, step: string): string => `${what}, before the step: ${step}. Change`,
  meanwhile: (time: string | null): string => `This happens ${fromStart(time)}, even if one of the ways above still has steps left.`,
  addFirst: 'Add a step at the beginning', addAfter: (what: string): string => `Add a step after: ${what}`,
  addInWay: (path: string, question: string): string => `Add a first step for those who answer ${path}: ${question}`,
  move: 'Move somewhere else', moving: (what: string): string => `Moving “${what}”. Choose a place on the map.`,
  movingInside: 'Everything inside the condition moves with it.',
  hereFirst: 'Move to the beginning', hereAfter: (what: string): string => `Move to after: ${what}`,
  hereInWay: (path: string, question: string): string => `Move to the way for ${path}: ${question}`,
  here: 'Here', stopMoving: 'Cancel the move', nowhere: 'There is no other place on the path for this step.',
  moved: (time: string | null): string => `Step moved. It happens ${fromStart(time)}.`, undo: 'Undo', undone: 'The step is back in its place.',
  removeWay: (n: number): string => `Everything inside the condition goes too: ${plural(n, { one: '1 step', two: '2 steps', many: '{n} steps' })}, including the text of the emails. This can’t be undone.`,
  removeMessage: 'The text of the email is deleted, and can’t be brought back.',
  keptSent: 'An email that already went to someone isn’t removed, so there is a record of what was sent.',
  waitTitle: 'How long to wait here', waitLabel: 'How long to wait before the step', waitHelp: 'What comes after it on the same way moves along with it.',
  total: (time: string | null): string => `That is: ${fromStart(time)}.`,
  writeMail: 'Edit the email', details: 'Step details',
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
    came_back: (n: number): string => `${formatNumber(n)} came back to the group`,
    field_changed: (n: number): string => `the detail changed for ${people(n)}`,
    date_changed: (n: number): string => `the date changed for ${people(n)}`,
    active_again: (n: number): string => `${formatNumber(n)} got in touch`,
    removed: (n: number): string => `${formatNumber(n)} removed from the list`,
    left_group: (n: number): string => `${formatNumber(n)} left the group`,
    file: (n: number): string => `${formatNumber(n)} asked for a file`,
    group: (n: number): string => `${formatNumber(n)} joined the group`,
  } as Record<string, (n: number) => string>,
  /** Why nothing goes out now, and what happens to the people meanwhile. The same words before turning on and after. */
  halted: {
    approval: 'Your account is still waiting for our approval, and until then this automation’s emails don’t go out. There is nothing you need to do, and we’ll email you when we approve.',
    inactive: 'Your plan isn’t active right now, so the emails don’t go out. They carry on when the plan is active again.',
    people: 'Your list has more people than your plan allows, so the emails don’t go out. They carry on when you upgrade or the list gets smaller.',
    quota: 'Your plan’s email allowance is used up. The emails carry on when the allowance renews or you upgrade.',
  } as Record<string, string>,
  meanwhile: 'People whose turn has come are waiting. An email more than 7 days late isn’t sent at all, and if several piled up for one person they go out one by one, not together.',
  /** A mailing holds the list of the smart group it starts from. */
  waitsFor: (subject: string): string => `New people in the group wait until ${subject ? `the campaign ${q(subject)}` : 'the campaign waiting for it'} goes out. Until then the group’s list doesn’t move, and afterwards people who came in during the last 7 days get the emails.`,
} as const;

/** The whole automation once more. */
export const copy = {
  open: 'Duplicate automation', done: 'A copy was made, turned off. Nobody is in it, and nothing is sent from it until you turn it on.',
  startGone: 'What this automation starts from no longer exists or was archived. Choose another start.',
  startGoneFixed: 'What this automation starts from no longer exists or was archived, and it can’t be turned on like this. Duplicate it, and choose another start in the copy.',
} as const;

export const exits = {
  title: 'When to stop partway',
  gone: '(no longer in use. Remove it or choose another)',
  always: 'Anyone removed from the list, always.',
  leftGroup: 'Anyone who leaves the group they started from.',
  leftByItself: 'Leaving the group doesn’t stop it here: your own emails, or time passing, take people out of it too.',
  backByItself: 'Coming back to the group doesn’t stop it here: your own emails, or time passing, bring people back to it too.',
  cameBack: 'Anyone who comes back to the group.', fieldChanged: 'Anyone whose detail changes to another value.', dateChanged: 'Anyone whose date changes.', activeAgain: 'Anyone who asks for a file or writes to us.',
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
  left_group: 'came back to the group and left it again', field_set: 'had the detail change again', form_confirmed: 'confirmed through the form again', quiet: 'got in touch and then went quiet again',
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
    happens: { message: 'The email is sent', add_to_group: 'Joins the group', remove_from_group: 'Leaves the group', move_to_group: 'Moves to the other group', set_field: 'The detail is filled in', clear_field: 'The detail is cleared', notify_owner: 'You get an alert', check: '' } as Record<string, string>,
    yes: 'Answer: yes', no: 'Answer: no',
    already: 'Already got this email, and won’t get it again', not_now: 'Can’t be sent to right now, for example because they haven’t confirmed yet or the address is blocked',
  },
  assumed: '(based on your choice)',
  rests: (when: string): string => `Sending waits until after Shabbat or the holiday: ${when}`,
  ends: 'End of series.',
  nothing: 'This path has no steps that would happen to them.',
  stopped: { removed: 'They aren’t on the active list, so they get nothing.', group: 'The series stops here: they are in a group that stops it.', file: 'The series stops here.', left_group: 'The series stops here.',
    came_back: 'The series stops here: they are in the group.', field_changed: 'The series stops here: their detail is different.', date_changed: 'The series stops here: their date is different.', active_again: 'The series stops here: they got in touch.' } as Record<string, string>,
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
    ? 'The path itself causes the thing it starts from, so people would go round in circles. Change the group, its conditions or the detail in the step.'
    : `The path moves people to the automation ${through.map((x) => `“${x}”`).join(', and from there to ')}, which sends them back here. So they don’t go round in circles, change a group or a detail, or pause it.`),
  /** Another one is on with the same start. */
  alsoOn: (names: readonly string[]): string => `${names.map((x) => `“${x}”`).join(' and ')} ${names.length === 1 ? 'is' : 'are'} on too and ${names.length === 1 ? 'starts' : 'start'} in the same way, so the same people will get the emails of all of them.`,
  noSteps: 'Add at least one email or action.',
} as const;

export const errors: Record<string, string> = {
  automation_date_invalid: 'Choose a date and time, up to a year ahead.',
  automation_date_past: 'That date has already passed.',
  automation_field_not_found: 'Choose a field. The one that was here may have been deleted.',
  automation_form_not_found: 'Choose a form. The one that was here may have been deleted.',
  automation_days_invalid: 'The number of days doesn’t fit. Up to a year before or after a date, and between 7 and 730 days without a sign.',
  automation_value_invalid: 'The value doesn’t fit this field. In a date write day, month and year, and in a number field write a number.',
  automation_move_same_group: 'Choose two different groups.',
  automation_exit_invalid: 'One of the reasons to stop isn’t complete.',
  automation_exit_is_start: 'You can’t stop because of the group the series starts from.',
  automation_repeat_invalid: 'Choose how often someone can go through the series again. For a group that fills by date it must be less than a year.',
  automation_exits_limit: 'Up to 5 reasons to stop.',
  automation_step_invalid: 'Choose what happens in this step.',
  automation_flow_limit: 'Up to 30 steps in an automation.',
  automation_place_invalid: 'Choose where the step goes on the path.',
  automation_check_in_path: 'You can put a condition inside a condition, but not another one inside that. Add it after the paths join.',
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
  form: { name: 'Form follow-up', body: 'Two emails for people who confirm joining through a particular form: at once and after 4 days. That way each form can have its own follow-up.' },
  before: { name: 'Reminder before a date', body: 'A personal email a week before a date you keep for each subscriber, such as the end of a subscription or an appointment.' },
  quiet: { name: 'We haven’t heard from you', body: 'One email to people who haven’t asked for a file or written for half a year, and a week later an alert to you with their addresses, so you can call.' },
  left: { name: 'Who left a group', body: 'When someone leaves an important group, for example customers, you get an alert. Nothing is sent to the person.' },
  yearly: { name: 'Yearly personal greeting', body: 'A greeting to each person on their date, every year. For example a birthday or anniversary.' },
};

export const RECIPES: readonly Recipe[] = he.RECIPES.map((r) => {
  const w = WORDS[r.key];
  return w ? { ...r, name: w.name, title: w.name, body: w.body } : r;
});
