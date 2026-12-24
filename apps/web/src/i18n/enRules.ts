/** apps/web/src/i18n/enRules.ts — the English of a smart group's conditions. The twin of `heRules.ts`. */
import { formatNumber as num } from '../lib/format.ts';

const count = (n: number, one: string, many: (n: string) => string): string => (n === 1 ? one : many(num(n)));
const last = (n: number): string => count(n, 'in the last day', (x) => `in the last ${x} days`);
const days = (n: number): string => count(n, '1 day', (x) => `${x} days`);
const times = (n: number): string => count(n, 'once', (x) => `${x} times`);
const messages = (n: number): string => count(n, '1 email', (x) => `${x} emails`);
const since = (n: number | null): string => (n === null ? '' : ` ${last(n)}`);
const HOW: Record<string, string> = { at_least: 'at least', at_most: 'at most', exactly: 'exactly' };
const never = (op: string, n: number): boolean => n === 0 && op !== 'at_least';

export const builder = {
  matchLead: 'People who meet',
  setLead: 'In this set they must meet',
  matchSetsLead: 'People who match',
  matchSetsLabel: 'How many sets must match',
  matchSets: { any: 'at least one of the sets', all: 'all the sets' },
  set: (n: number) => `Set ${n}`,
  joinSets: { any: 'or', all: 'and' },
  addSet: 'Add a set of conditions', addSetHelp: 'Another set lets you say “either these, or those”. For example: people from Leeds who asked for a file, or anyone who joined this month.',
  duplicateSet: 'Duplicate set', removeSet: 'Remove set', removeSetOf: (n: number) => `Remove set ${n}`, duplicateSetOf: (n: number) => `Duplicate set ${n}`,
  maxConditions: (n: number) => `Up to ${n} conditions in a set.`, maxSets: (n: number) => `Up to ${n} sets.`,
  up: 'Move up', down: 'Move down', duplicate: 'Duplicate',
  upOf: (n: number) => `Move up: condition ${n}`, downOf: (n: number) => `Move down: condition ${n}`, duplicateOf: (n: number) => `Duplicate: condition ${n}`,
  atTop: 'Already first', atEnd: 'Already last',
  moved: (n: number) => `The condition moved to place ${n}.`, duplicated: (n: number) => `Condition duplicated. The copy is condition ${n}.`, removed: 'Condition removed.',
  missing: 'Something is missing here. Complete the condition or remove it.',
  summary: 'In words', summaryEmpty: 'Once the conditions are complete, they are written here as one sentence.',
  sample: 'For example', sampleMore: (n: number) => `and ${num(n)} more`,
  noName: 'No name',
  start: 'Start from an example', startNone: 'No example', startHelp: 'The example fills in the conditions. You can change all of them.',
  others: 'This includes people we know nothing about on this point.',
};

export const kindGroups = { who: 'Who they are', choice: 'Groups and choices', sent: 'What was sent to them', did: 'What they did' };
export const kinds = {
  joined: 'When they joined', source: 'How they joined', import: 'A particular import', form: 'Joined through a form', address: 'Email address', name: 'Name', field: 'Field value',
  group: 'Group membership', topic: 'A topic they chose', choice: 'Breaks and general updates',
  broadcast: 'A particular campaign', mailed: 'Last send', mail_count: 'How many emails were sent', automation: 'Automation', bounce_count: 'Emails not accepted for now',
  file: 'File request', file_count: 'How often they asked for files', wrote: 'Wrote to our addresses', activity: 'No sign of life',
};
const COUNT_OPS = { at_least: 'At least', at_most: 'At most', exactly: 'Exactly' };
export const ops = {
  joined: { within: 'In the last days', before: 'More than … ago', ago: 'Exactly … ago', between: 'Between dates' },
  source: { is: 'Joined', is_not: 'Did not join' },
  import: { from: 'Added by the import', not_from: 'Not added by the import' },
  form: { joined: 'Joined through the form', not_joined: 'Did not join through the form' },
  address: { domain: 'Ends with the domain', not_domain: 'Does not end with the domain', contains: 'Contains', not_contains: 'Does not contain' },
  name: { is: 'Is', is_not: 'Is not', contains: 'Contains', not_contains: 'Does not contain', starts: 'Starts with', not_starts: 'Does not start with', not_empty: 'They have a name', empty: 'They have no name' },
  group: { any: 'In at least one of the groups', all: 'In all the groups', none: 'In none of the groups' },
  topic: { chosen: 'Chose the topic', not_chosen: 'Did not choose the topic', left_out: 'Answered and left it out' },
  choice: { paused: 'On a break now', not_paused: 'Not on a break', general_off: 'Asked for no general updates', general_on: 'Did not turn off general updates' },
  broadcast: { received: 'Was sent to them', not_received: 'Was not sent to them' },
  mailed: { within: 'Were sent something in the last days', not_within: 'Weren’t sent anything in the last days' },
  mail_count: COUNT_OPS, file_count: COUNT_OPS, bounce_count: COUNT_OPS,
  automation: { started: 'Started it', not_started: 'Did not start it', inside: 'Are in it now', finished: 'Finished it' },
  file: { requested: 'Asked for it', not_requested: 'Did not ask for it' },
  wrote: { within: 'Wrote in the last days', not_within: 'Did not write in the last days' },
};
export const sources = {
  inbound_email: 'By sending an email', web_form: 'With a form on a website', import: 'Everyone you added', file: 'By importing a file or a list', hand: 'Added by hand, one at a time', api: 'Through the API',
};

export const labels = {
  groups: 'Groups', addGroup: 'Add a group…', removeGroup: (name: string) => `Remove the group ${name}`, maxGroups: (n: number) => `Up to ${n} groups in a condition.`,
  import: 'Import', automation: 'Automation', topic: 'Topic', form: 'Form', anyForm: 'Any form',
  domain: 'Domain', domainPlaceholder: 'gmail.com', text: 'Text', from: 'From', to: 'Until', openEnd: 'One of them can be left empty.',
  count: 'How many', withinDays: 'Within how many last days', ever: 'Empty: at any time',
  noImports: 'You haven’t imported a list yet.', noAutomations: 'You have no automations yet.', noForms: 'You have no forms yet.', noTopics: 'You haven’t set topics on the preferences page yet.',
  importOf: (name: string | null, when: string, people: number) => `${name ?? 'Pasted list'} · ${when} · ${count(people, '1 person', (x) => `${x} people`)}`,
};
export const hints: Record<string, string> = {
  wrote: 'An email to one of the addresses you were given here. Replies to campaigns go straight to your own mailbox, so they are not counted.',
  activity: 'They asked for no file and did not write to our addresses. We never check who opened an email, so they may well be reading.',
  import: 'Only people this import added to the list. Anyone who was already on it is not included.',
  mail_count: 'Campaigns and automation emails.',
  bounce_count: 'The mailbox was full or did not answer. A mailbox that doesn’t exist leaves the list by itself.',
  automation: 'Anyone who left midway also counts as having started.',
  choice: 'By what they answered in the preferences email.', topic: 'By what they answered in the preferences email.',
};

export const said = {
  joinedWithin: (n: number) => `joined ${last(n)}`, joinedBefore: (n: number) => `joined more than ${days(n)} ago`, joinedAgo: (n: number) => `joined exactly ${days(n)} ago`,
  joinedBetween: (from: string | null, to: string | null) => (from === null ? `joined up to ${to}` : to === null ? `joined on ${from} or later` : `joined between ${from} and ${to}`),
  mailedWithin: (n: number) => `were sent something ${last(n)}`, mailedNotWithin: (n: number) => `weren’t sent anything ${last(n)}`,
  source: (value: keyof typeof SOURCE_SAID, not: boolean) => SOURCE_SAID[value][not ? 'no' : 'yes'],
  import: (name: string, not: boolean) => `${not ? 'weren’t' : 'were'} added by the import ${name}`,
  anyFile: 'asked for any file', noFile: 'asked for no file', file: (name: string, not: boolean) => `${not ? 'didn’t ask' : 'asked'} for the file ${name}`,
  since,
  mailCount: (op: string, n: number, d: number | null) => (never(op, n) ? `weren’t sent any email${since(d)}` : `were sent ${HOW[op]} ${messages(n)}${since(d)}`),
  fileCount: (op: string, n: number, d: number | null) => (never(op, n) ? `asked for no file${since(d)}` : `asked for files ${HOW[op]} ${times(n)}${since(d)}`),
  bounceCount: (op: string, n: number, d: number | null) => (never(op, n) ? `had every email accepted${since(d)}` : `had an email not accepted for now ${HOW[op]} ${times(n)}${since(d)}`),
  group: (op: string, names: string[]) => (names.length === 1 ? `are ${op === 'none' ? 'not ' : ''}in the group ${names[0]}`
    : `are in ${op === 'any' ? 'at least one' : op === 'all' ? 'all' : 'none'} of the groups ${names.join(', ')}`),
  form: (name: string | null, not: boolean) => `${not ? 'didn’t join' : 'joined'} through ${name === null ? 'a sign-up form' : `the form ${name}`}`,
  silent: (n: number) => `asked for no file and didn’t write to our addresses ${last(n)}`,
  broadcast: (name: string, not: boolean) => `${not ? 'weren’t' : 'were'} sent the campaign ${name}`,
  automation: (op: string, name: string) => `${({ started: 'started the automation', not_started: 'didn’t start the automation', inside: 'are now in the automation', finished: 'finished the automation' } as Record<string, string>)[op]} ${name}`,
  address: (op: string, v: string) => `have an address that ${({ domain: 'ends with', not_domain: 'doesn’t end with', contains: 'contains', not_contains: 'doesn’t contain' } as Record<string, string>)[op]} ${v}`,
  name: (op: string, v: string) => (op === 'empty' ? 'have no name' : op === 'not_empty' ? 'have a name'
    : `have a name that ${({ is: 'is', is_not: 'is not', contains: 'contains', not_contains: 'doesn’t contain', starts: 'starts with', not_starts: 'doesn’t start with' } as Record<string, string>)[op]} ${v}`),
  wrote: (n: number, not: boolean) => `${not ? 'didn’t write' : 'wrote'} to our addresses ${last(n)}`,
  topic: (op: string, name: string) => (op === 'chosen' ? `chose the topic ${name}` : op === 'not_chosen' ? `didn’t choose the topic ${name}` : `answered the preferences email and left out the topic ${name}`),
  choice: { paused: 'are on a break now', not_paused: 'are not on a break', general_off: 'asked for no general updates', general_on: 'didn’t turn off general updates' },
  named: (name: string) => `“${name}”`, gone: (name: string) => `“${name}” (no longer in use)`, unknown: '(deleted)',
  joined: (match: 'all' | 'any', parts: string[]) => parts.join(match === 'all' ? ', and ' : ', or '),
  sentence: (match: 'all' | 'any', sets: string[]) => `Who is in the group: ${sets.length === 1 ? sets[0] : sets.map((x) => `(${x})`).join(match === 'all' ? ' and ' : ' or ')}.`,
};
const SOURCE_SAID = {
  inbound_email: { yes: 'joined by sending an email', no: 'didn’t join by sending an email' }, web_form: { yes: 'joined with a form on a website', no: 'didn’t join with a form on a website' },
  import: { yes: 'were added by you', no: 'weren’t added by you' }, file: { yes: 'were added by importing a file or a list', no: 'weren’t added by importing a file or a list' },
  hand: { yes: 'were added by hand, one at a time', no: 'weren’t added by hand' }, api: { yes: 'were added through the API', no: 'weren’t added through the API' },
};
