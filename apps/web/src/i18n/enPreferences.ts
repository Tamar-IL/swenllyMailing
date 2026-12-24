/** apps/web/src/i18n/enPreferences.ts: the English twin of hePreferences.ts. The mails readers get are not here; they stay Hebrew. */
import type * as he from './hePreferences.ts';
import type { Words } from './words.ts';

export const section: typeof he.section = {
  title: 'What subscribers can choose',
  intro: 'Subscribers choose by email which messages to get, instead of unsubscribing altogether. They write you the word "העדפות" (preferences) and get a numbered list. They reply with numbers, and that is it.',
  enabled: 'On: subscribers can choose, and every campaign shows the address for choosing at the bottom',
  off: 'Off. Nothing changes for your subscribers.',
  offKept: 'Off. What subscribers already chose still applies, and they cannot change it. Anyone who writes "העדפות" is told how to unsubscribe.',
  topicsTitle: 'Topics',
  topicsHelp: 'Each topic is one of your regular groups. Subscribers see the name and description you write here, not the group name. The order here gives the numbers in the email.',
  general: 'The list always ends with the line "General updates". Anyone who does not choose it gets no campaigns outside the topics.',
  none: 'You have not chosen any topics yet.',
  noGroups: 'To set up a topic you need a regular group (not a smart group).',
  toGroups: 'Go to groups',
  add: 'Add topic',
  addFrom: 'Group to add',
  choose: 'Choose a group',
  full: (max: number) => `You can have up to ${max} topics.`,
  publicName: 'Name subscribers see',
  about: 'Short description (optional)',
  group: (name: string) => `Group: ${name}`,
  gone: 'The group was deleted or became a smart group. Remove the topic to save.',
  chose: (n: number) => (n === 0 ? 'Nobody has chosen it yet' : n === 1 ? '1 subscriber chose it' : `${n} subscribers chose it`),
  up: (name: string) => `Move ${name} up`,
  down: (name: string) => `Move ${name} down`,
  remove: (name: string) => `Remove the topic ${name}`,
  upShort: 'Up',
  downShort: 'Down',
  removeShort: 'Remove topic',
  number: (n: number) => `${n}.`,
  pause: (days: number) => `Also offer "Pause": ${days} days with no messages at all, then back automatically`,
  topicsOnly: 'Topics only: anyone who chose no topic also stops getting campaigns sent to the whole list',
  topicsOnlyHelp: 'By default, people outside a topic still get campaigns sent to everyone.',
  confirmOnlyTitle: 'Send only to people in a topic?',
  confirmOnly: 'A campaign to the whole list will not reach subscribers who are in none of the topics, including people who were never asked. You can turn this off at any time.',
  confirmOnlyYes: 'Yes, topics only',
  cancel: 'Cancel',
  stats: (answered: number) => (answered === 0 ? 'No subscriber has answered yet.' : answered === 1 ? '1 subscriber answered.' : `${answered} subscribers answered.`),
  statsNoGeneral: (n: number) => `${n} without general updates`,
  statsPaused: (n: number) => `${n} paused`,
  address: 'The address for choosing. An empty email sent to it gets the list back.',
  addressLabel: 'Preferences address',
  preview: 'Show the email that will be sent',
  previewTitle: 'This is the email a subscriber who has not chosen yet will get (in Hebrew, as they receive it)',
  previewSubject: 'Subject',
  previewStale: 'You changed something since. Press again to see the updated email.',
  save: 'Save choices',
  saved: 'Choices saved',
  unsaved: 'There are unsaved changes',
};

export const errors: typeof he.errors = {
  topics_invalid: 'Something in the topic list is not valid. Refresh the page and try again.',
  topics_too_many: 'There are too many topics.',
  topic_name: 'Each topic needs a short name (up to 40 characters) without addresses, links or long numbers.',
  topic_about: 'The description can be up to 120 characters, without addresses, links or long numbers.',
  topic_leave_word: 'The name or description contains a word that means unsubscribing (such as "הסר", "להסיר", "ביטול"). Word it differently: a subscriber who quotes the list would be removed by mistake.',
  topic_group: 'One of the groups is no longer available. Remove the topic and choose another group.',
  topic_twice: 'The same group appears twice.',
  topics_required: 'To turn this on you need at least one topic.',
};
export const failed = 'We could not save. Try again.';
export const previewFailed = 'We could not show the email.';

export const held: typeof he.held = {
  choice: (n: number) => (n === 1 ? '1 person will not get it, having chosen not to get messages like this' : `${n} people will not get it, having chosen not to get messages like this`),
  pause: (n: number) => (n === 1 ? '1 person is paused' : `${n} people are paused`),
  reportTitle: "By recipients' choice",
  reportChoice: (n: number) => (n === 1 ? '1 person did not get it, having chosen not to get messages like this.' : `${n} people did not get it, having chosen not to get messages like this.`),
  reportPause: (n: number) => (n === 1 ? '1 person did not get it while paused.' : `${n} people did not get it while paused.`),
  reason: { reader_choice: 'Chose not to get it', reader_pause: 'Paused' },
  memberSource: 'Chose it themselves',
};

export const person: Words<typeof he.person> = {
  title: 'What they chose to get',
  none: 'Has not chosen yet. Gets mail as usual.',
  wrote: (words: string) => `Wrote: ${words}`,
  picked: (names: string) => `Topics: ${names}`,
  nothing: 'Chose no topic',
  general: (on: boolean) => (on ? 'with general updates' : 'without general updates'),
  paused: (until: string) => `paused until ${until}`,
};
