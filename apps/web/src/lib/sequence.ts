/**
 * Ordering gate for responses to the same resource (CR-3). Each request takes a number when it
 * starts; a response is applied only when no later request's response (or action) has been
 * applied already. Two slow polls therefore cannot land out of order, and a poll that was in
 * flight when an action answered cannot roll the screen back.
 */
export type Sequencer = {
  start: () => number;
  accept: (seq: number) => boolean;
  supersede: () => void;
};

export function createSequencer(): Sequencer {
  let issued = 0;
  let applied = 0;
  return {
    start: () => ++issued,
    accept: (seq) => {
      if (seq < applied) return false;
      applied = seq;
      return true;
    },
    supersede: () => { applied = ++issued; },
  };
}
