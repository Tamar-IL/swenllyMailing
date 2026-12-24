/**
 * The broadcast footer and the RFC 8058 headers (AC-B3, AC-B6 — decision F1, UX §4.8), and the
 * F6 daily send window.
 *
 * Both are pure, so they are tested here character by character: the footer is a legal artefact
 * (identification of the sender + opt-out instructions) and the window is the thing that decides
 * whether a 1,000-person broadcast finishes in a day or in four.
 */
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  oneClickPath, renderBroadcastBody, renderFooter, unsubscribeAddressFor, unsubscribeHeaders,
  type FooterInput,
} from '../../src/domain/broadcast/footer.ts';
import { containsOptOutInstruction } from '../../src/domain/broadcast/filterLint.ts';
import { currentWindow, planPace } from '../../src/domain/broadcast/pace.ts';
import { RLM } from '../../src/lib/hebrew.ts';

const TOKEN = 'bcdefghijklmnopqrstuvwxyz2';

const footerInput = (over: Partial<FooterInput> = {}): FooterInput => ({
  ownerName: 'ישראל כהן',
  ownerContact: 'israel@gmail.com',
  tenantSlug: 'shop',
  platformMailDomain: 'mg.swenlly.test',
  unsubscribeToken: TOKEN,
  consentAt: new Date('2026-09-01T09:00:00.000Z'),
  consentMode: 'double_opt_in',
  ...over,
});

describe('AC-B3 / F1: the broadcast footer', () => {
  it('prints a PER-RECIPIENT unsubscribe address, not a broadcast-wide one', () => {
    const a = unsubscribeAddressFor(footerInput());
    const b = unsubscribeAddressFor(footerInput({ unsubscribeToken: 'zyxwvutsrqponmlkjihgfedcba' }));
    assert.equal(a, `cust-shop+unsub-${TOKEN}@mg.swenlly.test`);
    assert.notEqual(a, b, 'two recipients must never share an unsubscribe address');
  });

  it('says the three things AC-B6 requires: who sent it, why, and how to stop it', () => {
    const footer = renderFooter(footerInput());
    assert.match(footer, /ישראל כהן/, 'the sender is identified');
    assert.match(footer, /israel@gmail\.com/, 'with a contact detail');
    assert.match(footer, /ההודעה נשלחה אליכם כי אישרתם הצטרפות לרשימת התפוצה ב-01\/09\/2026\./);
    assert.match(footer, /להסרה מהרשימה, שלחו מייל ריק לכתובת:/);
    assert.match(footer, /ההסרה מיידית ואוטומטית\. אין צורך לכתוב דבר בגוף ההודעה\./);
    assert.equal(containsOptOutInstruction(footer), true);
  });

  it('does not say the business name twice when the owner\'s own line opens with it', () => {
    const who = (ownerName: string, ownerContact: string) => renderFooter(footerInput({ ownerName, ownerContact })).split('\n')[2]!.replaceAll(RLM, '');
    assert.equal(who('מאפיית הבית', 'מאפיית הבית, רחוב האלה 5, 03-0000000'), 'מאפיית הבית, רחוב האלה 5, 03-0000000');
    assert.equal(who('מאפיית הבית', 'מאפיית הבית'), 'מאפיית הבית');
    assert.equal(who('מאפיית הבית', 'רחוב האלה 5'), 'מאפיית הבית · רחוב האלה 5');
    assert.equal(who('אור', 'אורית כהן, 03-0000000'), 'אור · אורית כהן, 03-0000000', 'another word that begins the same is not the name');
  });

  it('prints the reply path honestly too, because recipients WILL hit Reply (F1 note 3)', () => {
    assert.match(renderFooter(footerInput()), /אפשר גם פשוט להשיב להודעה הזו במילה "הסר"/);
  });

  it('changes its first line under single opt-in — "you asked", not "you confirmed"', () => {
    const single = renderFooter(footerInput({ consentMode: 'single_opt_in' }));
    assert.match(single, /כי ביקשתם להצטרף לרשימת התפוצה ב-01\/09\/2026/);
    assert.doesNotMatch(single, /אישרתם/);
  });

  it('prefixes the LTR lines with U+200F so an RTL message does not visually jump (§4.0 rule 8)', () => {
    const footer = renderFooter(footerInput());
    const addressLine = footer.split('\n').find((l) => l.includes('+unsub-'));
    assert.ok(addressLine?.startsWith(RLM), 'the unsubscribe address line opens with a RIGHT-TO-LEFT MARK');
    assert.ok(footer.includes(`${RLM}israel@gmail.com`));
  });

  it('carries NO http link in the body (decision A9)', () => {
    assert.doesNotMatch(renderFooter(footerInput()), /https?:\/\//);
    assert.doesNotMatch(renderBroadcastBody('שלום', renderFooter(footerInput())), /https?:\/\//);
  });

  it('emits both RFC 8058 headers, mailto first and a one-click https target second', () => {
    const headers = unsubscribeHeaders({ ...footerInput(), appBaseUrl: 'https://app.swenlly.test/' });
    const listUnsub = headers.find((h) => h.name === 'List-Unsubscribe');
    assert.equal(listUnsub?.value,
      `<mailto:cust-shop+unsub-${TOKEN}@mg.swenlly.test>, <https://app.swenlly.test/u/shop/${TOKEN}>`);
    assert.equal(headers.find((h) => h.name === 'List-Unsubscribe-Post')?.value, 'List-Unsubscribe=One-Click');
  });

  it('the one-click path carries the tenant slug, so the route never needs a cross-tenant read', () => {
    assert.equal(oneClickPath('shop', TOKEN), `/u/shop/${TOKEN}`);
  });

  it('drops the one-click half entirely on a non-https base URL rather than emitting an http target', () => {
    const headers = unsubscribeHeaders({ ...footerInput(), appBaseUrl: 'http://localhost:3000' });
    assert.deepEqual(headers.map((h) => h.name), ['List-Unsubscribe'],
      'RFC 8058 §3.1 requires https; a Post header with no https target would be a claim we cannot back');
    assert.doesNotMatch(headers[0]!.value, /http/);
  });

  it('appends the owner-added wording without letting it replace the locked core', () => {
    const footer = renderFooter(footerInput({ extraText: 'תודה שאתם איתנו.' }));
    assert.match(footer, /תודה שאתם איתנו\./);
    assert.equal(containsOptOutInstruction(footer), true);
  });
});

describe('F6: the daily send window', () => {
  // Israel is UTC+3 in September (DST), so an 08:00 local window opens at 05:00Z.
  const septemberNoon = new Date('2026-09-08T09:00:00.000Z');

  it('anchors the window at the configured Israel-local hour', () => {
    const w = currentWindow(septemberNoon, 8);
    assert.equal(w.start.toISOString(), '2026-09-08T05:00:00.000Z');
    assert.equal(w.end.toISOString(), '2026-09-09T05:00:00.000Z');
  });

  it('puts 03:00 local in YESTERDAY\'s window — the buckets tile time, with no dead hours', () => {
    const smallHours = new Date('2026-09-09T00:30:00.000Z');   // 03:30 Israel
    const w = currentWindow(smallHours, 8);
    assert.equal(w.start.toISOString(), '2026-09-08T05:00:00.000Z');
  });

  it('follows DST rather than assuming +02:00 — January is UTC+2, September UTC+3', () => {
    const january = currentWindow(new Date('2026-01-15T12:00:00.000Z'), 8);
    assert.equal(january.start.toISOString(), '2026-01-15T06:00:00.000Z');
    assert.equal((january.end.getTime() - january.start.getTime()) / 3_600_000, 24);
  });

  it('takes the SMALLER of the tenant cap and the provider cap — never argues with the provider', () => {
    const plan = planPace({
      at: septemberNoon, startHour: 8, tenantDailyBudget: 1000, configDailyCap: 500,
      providerDailyBudget: 300, spentInWindow: 0, remaining: 1000,
    });
    assert.equal(plan.cap, 300);
    assert.equal(plan.budget, 300);
  });

  it('counts what has already gone out in this window against the cap', () => {
    const plan = planPace({
      at: septemberNoon, startHour: 8, tenantDailyBudget: null, configDailyCap: 300,
      providerDailyBudget: 300, spentInWindow: 290, remaining: 100,
    });
    assert.equal(plan.budget, 10);
  });

  it('F6\'s four-day broadcast: 1,000 recipients at 300/day resumes tomorrow and finishes on day 4', () => {
    const plan = planPace({
      at: septemberNoon, startHour: 8, tenantDailyBudget: null, configDailyCap: 300,
      providerDailyBudget: 300, spentInWindow: 0, remaining: 1000,
    });
    assert.equal(plan.budget, 300);
    assert.equal(plan.windowsRemaining, 3, '700 left after today, at 300 a window');
    assert.equal(plan.nextWindowAt.toISOString(), '2026-09-09T05:00:00.000Z');
    assert.equal(plan.estimatedCompletionAt.toISOString(), '2026-09-11T05:00:00.000Z');
  });

  it('reports a completion estimate of "now" when the whole broadcast fits in this window', () => {
    const plan = planPace({
      at: septemberNoon, startHour: 8, tenantDailyBudget: null, configDailyCap: 300,
      providerDailyBudget: 300, spentInWindow: 0, remaining: 12,
    });
    assert.equal(plan.windowsRemaining, 0);
    assert.equal(plan.estimatedCompletionAt.getTime(), septemberNoon.getTime());
  });

  it('refuses to invent a date when the cap is zero — the honest answer is "we cannot say"', () => {
    const plan = planPace({
      at: septemberNoon, startHour: 8, tenantDailyBudget: null, configDailyCap: 300,
      providerDailyBudget: 0, spentInWindow: 0, remaining: 5,
    });
    assert.equal(plan.cap, 0);
    assert.equal(plan.budget, 0);
    assert.equal(Number.isFinite(plan.windowsRemaining), false);
  });
});
