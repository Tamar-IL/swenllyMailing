/**
 * An owner whose screens are in English may be answered in English. A Hebrew owner is sent exactly what main sends.
 * What readers get stays Hebrew, and the live claim guard holds in English too: it was written against Hebrew first.
 */
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { contextItem, contextText, ENGLISH_ADDITION, rebuildInput } from '../../src/domain/assistant/history.ts';
import { itemHits } from '../../src/domain/assistant/egressGuard.ts';
import { claimMatches, guardReply } from '../../src/domain/assistant/replyGuard.ts';
import { ASSISTANT_TOOLS, PROMPT_VERSION } from '../../src/domain/assistant/prompt/index.ts';

describe('the assistant in English', () => {
  // Recorded from main's own code, before there was an English addition.
  const main = JSON.parse(readFileSync(new URL('../golden/assistant-prompt.he.json', import.meta.url), 'utf8')) as { promptVersion: string; input: unknown[]; tools: unknown };
  const turn = (seq: number, lang?: 'he' | 'en') => [
    { seq, role: 'owner' as const, content: { text: 'שלום' } },
    { seq: seq + 1, role: 'context' as const, content: { item: contextItem(contextText('ספרי קודש', 'ספרי קודש', lang)) } },
  ];
  const bytes = (v: unknown): string => JSON.stringify(v);

  it('sends a Hebrew owner byte for byte what main sends: prompt, context, tools and version', () => {
    for (const lang of [undefined, 'he'] as const) assert.equal(bytes(rebuildInput(turn(1, lang), 'm')), bytes(main.input));
    assert.equal(bytes(ASSISTANT_TOOLS), bytes(main.tools));
    assert.equal(PROMPT_VERSION, main.promptVersion);
  });

  it('adds the English instructions only for English screens, after the Hebrew context, and drops them on the way back', () => {
    const en = rebuildInput(turn(1, 'en'), 'm');
    assert.equal(bytes(en[0]), bytes(main.input[0]), 'the developer message is the same for both');
    assert.equal(contextText('ספרי קודש', 'ספרי קודש', 'en'), contextText('ספרי קודש', 'ספרי קודש') + ENGLISH_ADDITION);
    assert.match(ENGLISH_ADDITION, /language of the owner's last message: Hebrew, or English|Hebrew or English/);
    assert.match(ENGLISH_ADDITION, /FOR READERS .* stays in Hebrew/);
    assert.deepEqual(itemHits(contextItem(contextText('ספרי קודש', 'ספרי קודש', 'en'))), [], 'the egress scan passes it');
    const back = rebuildInput([...turn(1, 'en'), ...turn(3, 'he')], 'm');
    assert.equal(bytes(back), bytes([...main.input, ...main.input.slice(1)]));
  });

  it('catches an English claim of something only the owner’s click does', () => {
    for (const s of ['I deleted the group.', 'I’ve removed them from your list.', "I've activated the automation.", 'We turned on the welcome emails.',
      '12 subscribers have been added.', 'The import was approved.', 'It has been sent.', 'Scheduled successfully.', 'I sent it to all 500.']) {
      assert.ok(guardReply(s).includes('claims_action'), s);
    }
  });

  it('lets the honest English through', () => {
    for (const s of ['I did not delete anything.', 'You delete the group on its screen.', 'It will be sent when you press Send.',
      'I prepared a draft. Review it and press Send.', 'Subscribers are added only by you.', 'Have you removed the old price?']) {
      assert.deepEqual(claimMatches(s), [], s);
    }
  });
});
