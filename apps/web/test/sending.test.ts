import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { headline } from '../src/i18n/heSending.ts';

describe('the report says only what is true', () => {
  const o = { total: 4700, sent: 0, delivered: 0, queued: 4700, cancelled: false };
  it('nothing left yet: waiting, and no word of arrival', () => {
    assert.match(headline(o), /עדיין לא יצאה/);
    assert.doesNotMatch(headline(o), /קיבלו|הגיעו/);
  });
  it('sent but unconfirmed is not delivered', () => {
    assert.match(headline({ ...o, total: 5, sent: 5, queued: 0 }), /אין אישור/);
  });
  it('all delivered says so', () => {
    assert.match(headline({ ...o, total: 5, sent: 5, delivered: 5, queued: 0 }), /וכולם קיבלו/);
  });
});
