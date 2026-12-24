/** Every English dictionary, loaded only when English is chosen. Its type is the check: a missing English word stops the build. */
import type { Dictionaries } from './index.ts';
import type { Words } from './words.ts';
import * as main from './en.ts';
import * as setupWords from './enSetup.ts';

export const english: Partial<{ [K in keyof Dictionaries]: Words<Dictionaries[K]> }> = { main, setupWords };
