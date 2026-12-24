import assert from 'node:assert/strict';
import { test } from 'node:test';
import { isLang, LANGS } from '../../src/i18n/lang.ts';
import { LANG_NAMES } from '../../../web/src/i18n/lang.ts';

test('the server accepts exactly the screen languages the web app offers', () => {
  assert.deepEqual(Object.keys(LANG_NAMES).sort(), [...LANGS].sort());
  assert.equal(isLang('en'), true);
  for (const v of ['fr', 'EN', '', null, undefined, 1]) assert.equal(isLang(v), false, String(v));
});
