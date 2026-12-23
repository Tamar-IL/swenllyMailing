/**
 * A real mail client's reply is "כן" PLUS the quoted original. These are the shapes Gmail sends in
 * Hebrew and English, invisible marks included. Reading one as "unreadable" strands a subscriber;
 * reading a refusal as a yes would be worse, so both directions are pinned.
 */
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { readReply } from '../../src/lib/hebrew.ts';

const QUOTED = '\n\n> שלום,\n> השיבו כן\n';
const replies: [string, string][] = [
  ['Gmail Hebrew, with its direction marks',
    `\u202bבתאריך יום ה׳, 24 בדצמ׳ 2026 ב-0:45 מאת \u202aswenlly\u202c\u200f <\u202aa@b.co\u202c\u200f>:\u202c${QUOTED}`],
  ['an attribution opened with a right-to-left mark', `\u200fבתאריך יום ה׳ מאת swenlly:${QUOTED}`],
  ...['\u061c', '\u200e', '\u200f', '\u202b', '\u2067', '\ufeff'].map((mark): [string, string] => [
    `the live 2026-12-23 reply, behind U+${mark.charCodeAt(0).toString(16)}`,
    `${mark}בתאריך יום ה׳, 24 בדצמ׳ 2026 ב-0:45 מאת <no-reply@mg.swenlly.test>:${mark}${QUOTED}`]),
  ['a quote prefix behind a direction mark', '\u202b> שלום'],
  ['Gmail English on one line', `On Thu, Dec 24, 2026 at 12:45 AM shop <a@b.co> wrote:${QUOTED}`],
  ['Gmail English, wrapped before the address', `On Thu, Dec 24, 2026 at 12:45 AM shop <\ncust-shop+confirm-abc@mg.swenlly.com> wrote:${QUOTED}`],
  ['Gmail English, wrapped before "wrote:"', `On Thu, Dec 24, 2026 at 12:45 AM shop <a@b.co>\nwrote:${QUOTED}`],
  ['Gmail English, wrapped twice', `On Thu, Dec 24, 2026 at 12:45 AM shop\n<a@b.co>\nwrote:${QUOTED}`],
];

describe('a reply with the original quoted underneath', () => {
  for (const [name, quote] of replies) {
    it(name, () => {
      assert.equal(readReply(`כן\n\n${quote}`), 'affirmative');
      assert.equal(readReply(`הסר\r\n\r\n${quote.replaceAll('\n', '\r\n')}`), 'unsubscribe');
      assert.equal(readReply(`לא\n\n${quote}`), 'unreadable');
      assert.equal(readReply(quote), 'unreadable', 'the quoted "כן" is ours, not an answer');
    });
  }

  it('does not mistake the sender\'s own second line for a quote', () => {
    for (const own of ['On second thought, no', 'On reflection\nno', 'On Monday Dana\nwrote: no', '\u202bלא']) {
      assert.equal(readReply(`כן\n${own}`), 'unreadable', own);
    }
  });
});
