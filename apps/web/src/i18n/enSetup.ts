/** English twin of `heSetup.ts`. */
import type { SetupStatus, SetupStep } from '../lib/setup.ts';

export const setupNav = { manualButton: 'Set up by hand' } as const;

export const setupList = {
  title: 'Get started: four steps',
  progress: '{done} of {total} done',
  addressReady: 'Your sign-up address is ready',
  stepTitle: '{n}. {name}',
  loadFailed: 'We couldn’t load the setup steps.',
  skip: 'Skip',
  unskip: 'Undo skip',
  skipAria: 'Skip the step: {name}',
  unskipAria: 'Undo skipping the step: {name}',
  skipFailed: 'We couldn’t save your choice. Try again.',
  completeToast: 'Setup is done. You can write your first campaign.',
  regionLabel: 'Setup steps',
} as const;

export const stepName: Record<SetupStep, string> = {
  recipients: 'Subscribers',
  groups: 'Groups',
  template: 'Template',
  test_email: 'Test email',
};
export const stepPath: Record<SetupStep, string> = {
  recipients: '/subscribers/import',
  groups: '/subscribers/groups',
  template: '/broadcasts/templates',
  test_email: '/setup/test-email',
};
export const stateWord: Record<SetupStatus, string> = {
  done: 'Done',
  in_progress: 'In progress',
  not_started: 'Not yet',
  skipped: 'Skipped',
  expired: 'Expired',
};

export const stepSub = {
  recipients: {
    held: '{n} saved · kept until {when} · invitations go out after approval',
    sent: '{n} added · {m} already confirmed',
    heldNoDate: '{n} saved · invitations go out after approval',
    expired: 'The list was deleted because it wasn’t sent in time. You can upload it again.',
    expiredOn: 'The list was deleted on {when} because it wasn’t sent in time. You can upload it again.',
    expiredHeld: 'The list was deleted because invitations aren’t available yet. You can skip this step, or upload the list again when they are.',
    expiredHeldOn: 'The list was deleted on {when} because invitations aren’t available yet. You can skip this step, or upload the list again when they are.',
    waiting: 'An import is waiting for your approval: {n} addresses.',
    waitingNoCount: 'An import is waiting for your approval.',
    signedUp: 'Active subscribers already on your list: {n}.',
    savedNoDetail: 'The list was saved.',
    skipped: 'Skipped. People can still join through your address.',
    notStarted: 'Upload a file or add a single address.',
  },
  groups: {
    doneOne: '1 group',
    doneTwo: '2 groups',
    doneMany: '{n} groups',
    skipped: 'Skipped: everyone is on one list',
    optional: 'Optional: everyone is on one list',
  },
  template: {
    doneOne: '1 template saved',
    doneTwo: '2 templates saved',
    doneMany: '{n} templates saved',
    unsaved: 'You have a draft that isn’t saved as a template yet.',
    skipped: 'Skipped',
    optional: 'Optional',
  },
  testEmail: {
    done: 'Sent to {address}',
    doneNoAddress: 'Sent, and you confirmed it arrived.',
    waiting: 'Waiting for you to confirm it arrived',
    waitingAt: 'Sent to {address}, waiting for you to confirm it arrived',
    skipped: 'Skipped',
    notStarted: 'Send a test to a verified address of yours.',
  },
} as const;

export const testEmailScreen = {
  title: 'Test email',
  intro: 'A test you sent and haven’t yet confirmed shows up here.',
  sentTo: 'The test was sent to {address}.',
  queued: 'The test is on its way to {address}…',
  unknownAddress: 'the address you chose',
  empty: 'No test is waiting for confirmation.',
  emptyHint: 'Send yourself a test email and check that it arrives.',
  loadFailed: 'We couldn’t load the test that is waiting.',
  confirmedNow: 'You confirmed that the email arrived.',
} as const;

export const setupStrip = {
  label: 'Setup progress',
  text: 'Setup · step {n} of {total}: {name}',
  next: 'Continue',
  dismiss: 'Hide',
} as const;
