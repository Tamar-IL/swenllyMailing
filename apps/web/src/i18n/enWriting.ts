/** English twin of `heWriting.ts`. */
import * as he from './heWriting.ts';

export const save = {
  saved: 'Draft saved',
  savedUnfinished: (n: number): string => (n === 1 ? 'Draft saved, including the part that isn’t finished.' : `Draft saved, including the ${n} parts that aren’t finished.`),
  offline: 'No connection to the server. What you wrote is kept in this browser for now, and we’ll save the draft by ourselves when the connection returns.',
  offlineOnly: 'No connection to the server, and this browser won’t keep a copy. Don’t close the page. We’ll keep trying.',
  retry: 'Try again now',
  expired: 'Your sign-in expired, so the latest changes aren’t saved yet.',
  conflict: 'Saving stopped: the draft was changed somewhere else.',
  busy: 'Waiting to save',
} as const;

export const conflict = {
  title: 'This draft was changed somewhere else.',
  body: 'Maybe in another tab, on another device, or by the assistant. We overwrote nothing: the newer version is saved, and what you wrote here is still on screen.',
  keepCopy: 'Save what I wrote as a separate draft',
  loadNewer: 'Open the newer version',
  loadNewerNote: 'Opening the newer version deletes what you wrote here that wasn’t saved.',
  replace: 'Save what I wrote over the newer version',
  copied: 'What you wrote was saved as a new draft. The earlier draft was not changed.',
} as const;

export const restore = {
  found: (when: string): string => `This browser holds unsaved changes from ${when}.`,
  foundNew: (when: string): string => `This browser holds an unsaved campaign from ${when}.`,
  subject: (s: string): string => `Subject: ${s}`,
  use: 'Restore',
  drop: 'Delete',
  done: 'Changes restored',
} as const;

export const signIn = {
  title: 'Your sign-in expired',
  body: 'What you wrote is still here. Type your password to carry on where you were.',
  as: (email: string): string => `Signing in as ${email}`,
  submit: 'Sign in and continue',
  later: 'Not now',
  open: 'Sign in again',
} as const;

export const leave = {
  title: 'Leave without saving?',
  kept: 'The latest changes aren’t saved on the server yet. They are kept in this browser, and we’ll offer to restore them when you return.',
  lost: 'The latest changes weren’t saved. If you leave now they will be deleted.',
  signOut: 'The latest changes aren’t saved on the server yet. Signing out deletes them from this browser.',
  stay: 'Stay here',
  go: 'Leave',
} as const;

export const check = {
  waiting: 'The filter check will run when you start writing.',
  running: 'Checking it will pass the filter…',
  tick: 'To send, tick that you have read the warnings.',
} as const;

export const preview = {
  sampleNote: (name: string): string => `A sample name is shown instead of the name: ${name}.`,
  sampleName: he.preview.sampleName,
} as const;

export const heartbeat = {
  nothingYet: 'The system is ready. No email has reached it yet.',
  last: (when: string): string => `The last email arrived ${when}`,
} as const;

export const sentArchived = {
  title: 'No sent campaigns here',
  body: (n: number): string => (n === 1 ? 'There is 1 campaign in the archive.' : `There are ${n} campaigns in the archive.`),
  open: 'Open the archive',
} as const;
