/**
 * The designed composer in a real DOM: keyboard use, autosave order, mode switching, automation step mode,
 * the schedule in the send modal, and axe over the editor. Every save is a scripted answer.
 */
import { rtl, React, router, hooks, he, installFetch, calls, wait } from './helpers/dom.tsx';
import { describe, it, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import * as heD from '../src/i18n/heDesigner.ts';

// The preview frames must not try to load anything.
(window as unknown as { happyDOM: { settings: { disableIframePageLoading: boolean; handleDisabledFileLoadingAsSuccess?: boolean } } })
  .happyDOM.settings.disableIframePageLoading = true;

const { render, cleanup, fireEvent, waitFor, act } = rtl;
const { MemoryRouter, Route, Routes } = router;
const { ComposerScreen } = await import('../src/pages/Composer.tsx');
const { SendModal } = await import('../src/components/sendModal.tsx');
import type { BroadcastReview, EmailDesign } from '../src/lib/api.ts';

const B = '33333333-3333-4333-8333-333333333333';
const A = '44444444-4444-4444-8444-444444444444';

const block = (id: string, type: string, extra: Record<string, unknown>) => ({ id, type, showTo: null, ...extra });
const stored: EmailDesign = {
  version: 1, palette: 'navy', accent: null, font: 'modern', masthead: true, preheader: '',
  blocks: [
    block('h', 'heading', { text: 'כותרת ראשונה', level: 2, align: 'start' }),
    block('t', 'text', { text: 'פסקה שנייה', align: 'start', size: 'normal' }),
  ] as EmailDesign['blocks'],
};
const review = (over: Partial<BroadcastReview> = {}): BroadcastReview => ({
  id: B, status: 'draft', pausedReason: null, resumable: false, alreadyReceived: 0, remaining: 0, contentVersion: 1, contentDigest: 'd1',
  subject: '[פרסומת] מבצע', bodyText: 'טקסט', bodyHtml: null, design: stored, sendLockedAt: null, fromTemplateId: null,
  audience: { kind: null, groupId: null, groupName: null, groupArchived: false, choiceRequired: false, sendable: 5, excluded: { pending: 0, unsubscribed: 0, bounced: 0, suppressed: 0, test: 0 } },
  ...over,
});
const draftJson = { id: B, subject: '[פרסומת] מבצע', bodyText: 'טקסט', status: 'draft' };
const lintPass = { findings: [], blocking: [], warnings: [], status: 'pass', sendable: true, labelling: {} };
const base = (extra: Record<string, unknown> = {}) => installFetch({
  '/api/home': () => ({ json: { counters: { active: 5, pending: 0 } } }),
  '/api/settings': () => ({ json: { settings: { commercialLabel: true, senderIdentityLine: 'חנות', unsubscribeIntro: '' }, unsubscribeCore: '' } }),
  '/api/files': () => ({ json: { files: [] } }),
  '/api/groups': () => ({ json: { groups: [] } }),
  [`/api/broadcasts/${B}/review`]: () => ({ json: review() }),
  [`POST /api/broadcasts/${B}/lint`]: () => ({ json: lintPass }),
  [`PATCH /api/broadcasts/${B}`]: () => ({ json: draftJson }),
  'POST /api/broadcasts': () => ({ json: draftJson }),
  ...extra,
} as never);

function SignedIn({ children }: { children: React.ReactNode }) {
  const { state } = hooks.useAuth();
  return state.status === 'signedIn' ? <>{children}</> : null;
}
const mount = (path = '/broadcasts/new') => render(
  <hooks.ToastProvider><hooks.AuthProvider><SignedIn>
    <MemoryRouter initialEntries={[path]}><Routes><Route path="broadcasts/new" element={<ComposerScreen />} /></Routes></MemoryRouter>
  </SignedIn></hooks.AuthProvider></hooks.ToastProvider>,
);
const open = async (path = `/broadcasts/new?draft=${B}`) => {
  const ui = mount(path);
  await waitFor(() => assert.equal(ui.container.querySelectorAll('li.dblock').length, 2), { timeout: 3000 });
  return ui;
};
const order = (ui: ReturnType<typeof render>) => [...ui.container.querySelectorAll('li.dblock')].map((li) => li.getAttribute('data-block'));
const lastPatch = (log: ReturnType<typeof base>) => calls(log, 'PATCH', `/api/broadcasts/${B}`).at(-1)!.body as { design?: EmailDesign; bodyText?: string; subject?: string };
const button = (ui: ReturnType<typeof render>, name: string) => ui.getByRole('button', { name });

afterEach(() => cleanup());

describe('designer: a new message', () => {
  it('opens designed, offers a ready design or a blank page, and creates nothing by itself', async () => {
    const log = base();
    const ui = mount();
    await ui.findByText(heD.editor.emptyTitle);
    assert.equal((ui.getByRole('radio', { name: heD.mode.designed }) as HTMLInputElement).checked, true);
    button(ui, heD.editor.fromGallery); button(ui, heD.editor.blank);
    await wait(1200);
    assert.equal(calls(log, 'POST', '/api/broadcasts').length, 0);
  });

  it('adds a block from the menu, focuses its first field, and saves a DESIGN with no bodyText', async () => {
    const log = base();
    const ui = mount();
    fireEvent.click(await ui.findByRole('button', { name: heD.editor.blank }));
    const menu = ui.getByRole('dialog');
    fireEvent.click(menu.querySelector('[data-type="text"]')!);
    await waitFor(() => assert.equal(document.activeElement?.tagName, 'TEXTAREA'));
    await wait(1100);
    assert.equal(calls(log, 'POST', '/api/broadcasts').length, 0, 'an empty block is not sent to the server');
    fireEvent.change(document.activeElement!, { target: { value: 'שלום' } });
    await waitFor(() => assert.equal(calls(log, 'POST', '/api/broadcasts').length, 1), { timeout: 3000 });
    const sent = calls(log, 'POST', '/api/broadcasts')[0]!.body as { design: EmailDesign; bodyText?: string };
    assert.equal(sent.bodyText, undefined);
    assert.equal(sent.design.blocks[0]!.type, 'text');
    await waitFor(() => assert.equal(ui.container.querySelector('iframe')?.getAttribute('src')?.startsWith(`/api/broadcasts/${B}/preview`), true));
    assert.equal(ui.container.querySelector('iframe')!.getAttribute('sandbox'), '');
  });
});

describe('designer: keyboard and undo', () => {
  it('moves with the buttons and the handle arrows, keeps focus, announces, and saves the new order', async () => {
    const log = base();
    const ui = await open();
    const down = button(ui, `${heD.editor.down}: ${heD.BLOCKS.heading.name}, 1`);
    down.focus(); fireEvent.click(down);
    assert.deepEqual(order(ui), ['t', 'h']);
    ui.getByText(heD.editor.moved(2, 2));
    // the block is now last, so "down" is disabled and focus moves to "up"
    await waitFor(() => assert.equal(document.activeElement?.getAttribute('aria-label'), `${heD.editor.up}: ${heD.BLOCKS.heading.name}, 2`));
    const grip = ui.container.querySelector<HTMLElement>('[data-block="h"] [data-grip]')!;
    fireEvent.keyDown(grip, { key: 'ArrowUp' });
    assert.deepEqual(order(ui), ['h', 't']);
    fireEvent.keyDown(grip, { key: 'ArrowDown' });
    await waitFor(() => assert.deepEqual(lastPatch(log).design!.blocks.map((b) => b.id), ['t', 'h']), { timeout: 3000 });
  });

  it('pointer drag on the handle drops the block where the pointer is, and Escape cancels', async () => {
    base();
    const ui = await open();
    const cards = [...ui.container.querySelectorAll<HTMLElement>('li.dblock')];
    cards.forEach((c, i) => { c.getBoundingClientRect = () => ({ top: i * 100, height: 100 } as DOMRect); });
    const grip = cards[0]!.querySelector<HTMLElement>('[data-grip]')!;
    const move = (type: string, clientY: number) => act(() => { window.dispatchEvent(new (window as unknown as { PointerEvent: typeof MouseEvent }).PointerEvent(type, { clientY })); });
    fireEvent.pointerDown(grip, { button: 0 });
    move('pointermove', 180);
    fireEvent.keyDown(window, { key: 'Escape' });
    assert.deepEqual(order(ui), ['h', 't']);
    fireEvent.pointerDown(grip, { button: 0 });
    move('pointermove', 180); move('pointerup', 180);
    assert.deepEqual(order(ui), ['t', 'h']);
  });

  it('duplicate and delete, with an undo for the delete and Ctrl+Z / Ctrl+Shift+Z for everything', async () => {
    base();
    const ui = await open();
    fireEvent.click(button(ui, `${heD.editor.duplicate}: ${heD.BLOCKS.text.name}, 2`));
    assert.equal(order(ui).length, 3);
    fireEvent.click(button(ui, `${heD.editor.remove}: ${heD.BLOCKS.heading.name}, 1`));
    assert.equal(order(ui).includes('h'), false);
    fireEvent.click(button(ui, heD.editor.undoRemove));
    assert.equal(order(ui)[0], 'h');
    const editor = ui.container.querySelector('.deditor')!;
    fireEvent.keyDown(editor, { key: 'z', ctrlKey: true });
    assert.equal(order(ui).includes('h'), false);
    fireEvent.keyDown(editor, { key: 'z', ctrlKey: true, shiftKey: true });
    assert.equal(order(ui)[0], 'h');
  });

  it('the toolbar marks the selection, Ctrl+B too, and "הוספת שם" asks for the fallback', async () => {
    base();
    const ui = await open();
    fireEvent.click(ui.container.querySelector('[data-block="t"] [data-toggle]')!);
    const area = ui.getByLabelText(heD.fields.text) as HTMLTextAreaElement;
    area.setSelectionRange(0, 4);
    fireEvent.click(button(ui, heD.rich.bold));
    assert.equal(String(area.value), '**פסקה** שנייה');
    area.setSelectionRange(2, 6);
    fireEvent.keyDown(area, { key: 'b', ctrlKey: true });
    assert.equal(String(area.value), 'פסקה שנייה');
    const len = String(area.value).length;
    area.setSelectionRange(len, len);
    fireEvent.click(ui.container.querySelector<HTMLElement>('[data-block="t"] .rich__btn--name')!);
    fireEvent.change(ui.getByLabelText(heD.rich.fallback), { target: { value: 'חברים' } });
    fireEvent.click(button(ui, heD.rich.insert));
    assert.equal(String(area.value), 'פסקה שנייה{שם|חברים}');
  });

  it('every control in the editor is a native control or reachable by Tab, and every icon button is named', async () => {
    base();
    const ui = await open();
    fireEvent.click(ui.container.querySelector('[data-block="t"] [data-toggle]')!);
    for (const el of ui.container.querySelectorAll<HTMLElement>('.deditor [onclick], .deditor [role="button"]')) assert.equal(el.tagName, 'BUTTON');
    for (const b of ui.container.querySelectorAll('button')) {
      assert.ok((b.getAttribute('aria-label') ?? b.textContent ?? '').trim() !== '', b.outerHTML.slice(0, 120));
    }
    assert.equal(ui.container.querySelector('[data-block="t"] [data-toggle]')!.getAttribute('aria-expanded'), 'true');
  });

  it('axe finds nothing in the designed composer with a block open', async () => {
    base();
    const ui = await open();
    fireEvent.click(ui.container.querySelector('[data-block="t"] [data-toggle]')!);
    const { default: axe } = await import('axe-core');
    // happy-dom has no layout or colours, and a frame it did not load has no document.
    const result = await axe.run(ui.container, { iframes: false, rules: { 'color-contrast': { enabled: false }, region: { enabled: false } } });
    assert.deepEqual(result.violations.map((v) => `${v.id}: ${v.nodes.map((n) => n.html.slice(0, 100)).join(' | ')}`), []);
  });
});

describe('designer: autosave and server refusals', () => {
  it('saves are single-flight and in order: the last words typed are the last saved', async () => {
    let release!: () => void;
    const gate = new Promise<void>((r) => { release = r; });
    let n = 0;
    const log = base({ [`PATCH /api/broadcasts/${B}`]: async () => { n += 1; if (n === 1) await gate; return { json: draftJson }; } });
    const ui = await open();
    fireEvent.click(ui.container.querySelector('[data-block="t"] [data-toggle]')!);
    const area = ui.getByLabelText(heD.fields.text);
    fireEvent.change(area, { target: { value: 'אחד' } });
    await wait(1100);
    fireEvent.change(area, { target: { value: 'שתיים' } });
    await wait(1100);
    assert.equal(calls(log, 'PATCH', `/api/broadcasts/${B}`).length, 1, 'the second waits for the first');
    release();
    await waitFor(() => assert.equal(calls(log, 'PATCH', `/api/broadcasts/${B}`).length, 2), { timeout: 3000 });
    assert.equal((lastPatch(log).design!.blocks[1] as { text: string }).text, 'שתיים');
  });

  it('a design_invalid refusal is shown in Hebrew beside the block its path points at', async () => {
    base({ [`PATCH /api/broadcasts/${B}`]: () => ({ status: 400, json: { error: 'design_invalid', message: 'design_invalid', path: 'blocks.1.text', problem: 'reserved_token' } }) });
    const ui = await open();
    fireEvent.click(ui.container.querySelector('[data-block="t"] [data-toggle]')!);
    fireEvent.change(ui.getByLabelText(heD.fields.text), { target: { value: 'x' } });
    await ui.findByText(heD.issues.reserved_token, { selector: '.field__error' }, { timeout: 3000 });
    assert.ok(ui.container.querySelector('[data-block="t"]')!.classList.contains('has-error'));
    assert.equal(button(ui, he.composer.send).hasAttribute('disabled'), true);
  });

  it('designed to plain text asks first, then sends design: null and keeps the server words', async () => {
    const log = base({ [`PATCH /api/broadcasts/${B}`]: () => ({ json: { ...draftJson, bodyText: 'המילים מהשרת' } }) });
    const ui = await open();
    fireEvent.click(ui.getByRole('radio', { name: heD.mode.text }));
    ui.getByText(heD.mode.toTextBody);
    fireEvent.click(button(ui, heD.mode.toTextKeep));
    assert.equal(order(ui).length, 2);
    fireEvent.click(ui.getByRole('radio', { name: heD.mode.text }));
    fireEvent.click(button(ui, heD.mode.toTextConfirm));
    await waitFor(() => assert.equal((ui.getByLabelText(he.composer.body) as HTMLTextAreaElement).value, 'המילים מהשרת'), { timeout: 3000 });
    assert.equal(calls(log, 'PATCH', `/api/broadcasts/${B}`).find((c) => 'design' in c.body!)!.body!['design'], null);
  });

  it('a text draft opens as text, and one click designs it', async () => {
    const log = base({
      [`/api/broadcasts/${B}/review`]: () => ({ json: review({ design: null, bodyText: 'גוף' }) }),
      'POST /api/design/from-text': () => ({ json: { design: stored } }),
    });
    const ui = mount(`/broadcasts/new?draft=${B}`);
    await waitFor(() => assert.equal((ui.getByLabelText(he.composer.body) as HTMLTextAreaElement).value, 'גוף'));
    fireEvent.click(button(ui, heD.mode.convert));
    await waitFor(() => assert.equal(order(ui).length, 2), { timeout: 3000 });
    assert.equal(calls(log, 'POST', '/api/design/from-text')[0]!.body!['subject'], '[פרסומת] מבצע');
    await waitFor(() => assert.ok(lastPatch(log).design), { timeout: 3000 });
    assert.equal(lastPatch(log).bodyText, undefined);
  });
});

describe('designer: an automation message', () => {
  it('has no audience, send or second subject, links back, and never sends an audience', async () => {
    const log = base({ [`/api/broadcasts/${B}/review`]: () => ({ json: review({ automationId: A }) }) });
    const ui = await open(`/broadcasts/new?draft=${B}&automation=${A}`);
    for (const link of ui.getAllByRole('link', { name: heD.step.back })) assert.equal(link.getAttribute('href'), `/automations/${A}`);
    assert.equal(ui.queryByRole('button', { name: he.composer.send }), null);
    assert.equal(ui.queryByRole('checkbox', { name: heD.subjectB.toggle }), null);
    assert.equal(ui.queryByText(he.composer.recipients), null);
    fireEvent.change(ui.getByLabelText(he.composer.subject), { target: { value: 'חדש' } });
    await waitFor(() => assert.equal(calls(log, 'PATCH', `/api/broadcasts/${B}`).length, 1), { timeout: 3000 });
    const body = calls(log, 'PATCH', `/api/broadcasts/${B}`)[0]!.body!;
    assert.equal('audienceKind' in body || 'subjectB' in body, false);
  });

  it('going back right after typing saves first; leaving by another way sends the edit too', async () => {
    const log = base({ [`/api/broadcasts/${B}/review`]: () => ({ json: review({ automationId: A }) }) });
    const ui = await open(`/broadcasts/new?draft=${B}&automation=${A}`);
    fireEvent.change(ui.getByLabelText(he.composer.subject), { target: { value: 'ברגע האחרון' } });
    fireEvent.click(ui.getAllByRole('link', { name: heD.step.back })[0]!);
    await waitFor(() => assert.equal(lastPatch(log)['subject'], 'ברגע האחרון'), { timeout: 600 });
    cleanup();
    const again = base({ [`/api/broadcasts/${B}/review`]: () => ({ json: review({ automationId: A }) }) });
    const ui2 = await open(`/broadcasts/new?draft=${B}&automation=${A}`);
    fireEvent.change(ui2.getByLabelText(he.composer.subject), { target: { value: 'ועוד אחד' } });
    ui2.unmount();
    await waitFor(() => assert.equal(lastPatch(again)['subject'], 'ועוד אחד'), { timeout: 600 });
  });

  it('emptying the message is saved as empty before going back: the old words are not left behind to be sent', async () => {
    const log = base({ [`/api/broadcasts/${B}/review`]: () => ({ json: review({ automationId: A }) }) });
    const ui = await open(`/broadcasts/new?draft=${B}&automation=${A}`);
    for (let n = order(ui).length; n > 0; n--) fireEvent.click(ui.getAllByRole('button', { name: new RegExp(`^${heD.editor.remove}: `) })[0]!);
    fireEvent.click(ui.getAllByRole('link', { name: heD.step.back })[0]!);
    await waitFor(() => assert.equal(ui.queryByLabelText(he.composer.subject) === null, true));
    const sent = calls(log, 'PATCH', `/api/broadcasts/${B}`).at(-1)!.body as { design: unknown; unfinished: { blocks: unknown[] } };
    assert.deepEqual([sent.design, sent.unfinished.blocks], [null, []]);
  });

  it('a step of a running automation is read-only, not an error', async () => {
    const log = base({ [`/api/broadcasts/${B}/review`]: () => ({ json: review({ status: 'sending', automationId: A }) }) });
    const ui = await open(`/broadcasts/new?draft=${B}&automation=${A}`);
    ui.getByText(heD.step.active);
    assert.equal(ui.container.querySelector('.deditor__fields')!.hasAttribute('disabled'), true);
    await wait(1200);
    assert.equal(calls(log, 'PATCH', `/api/broadcasts/${B}`).length, 0);
  });
});

describe('designer: the second subject', () => {
  it('is saved once written, and cleared when unticked', async () => {
    const log = base();
    const ui = await open();
    fireEvent.click(ui.getByRole('checkbox', { name: heD.subjectB.toggle }));
    fireEvent.change(ui.getByLabelText(heD.subjectB.label), { target: { value: 'נושא אחר' } });
    await waitFor(() => assert.equal(calls(log, 'PATCH', `/api/broadcasts/${B}`).at(-1)?.body!['subjectB'], 'נושא אחר'), { timeout: 3000 });
    fireEvent.click(ui.getByRole('checkbox', { name: heD.subjectB.toggle }));
    await waitFor(() => assert.equal(calls(log, 'PATCH', `/api/broadcasts/${B}`).at(-1)?.body!['subjectB'], null), { timeout: 3000 });
  });
});

describe('send modal: designed preview and scheduling', () => {
  const modal = (extra: Partial<BroadcastReview> = {}) => {
    const log = installFetch({
      [`/api/broadcasts/${B}/review`]: () => ({ json: review({ subjectB: '[פרסומת] אחר', ...extra }) }),
      [`POST /api/broadcasts/${B}/send-lock`]: () => ({ json: { ok: true } }),
      [`POST /api/broadcasts/${B}/schedule`]: () => ({ json: { ok: true, broadcast: {}, sendAt: '2027-01-01T07:00:00Z', jobId: null, lint: {} } }),
    });
    const ui = render(
      <hooks.ToastProvider>
        <SendModal
          open broadcastId={B} groups={[]} activeTotal={5} ownerEmail="o@example.com" displayName="חנות" lintWarned={false} acknowledgeWarnings={false}
          onAudienceChange={async () => {}} onClose={() => {}} onScheduled={() => {}} onRefused={() => {}}
        />
      </hooks.ToastProvider>,
    );
    return { ui, log };
  };

  it('shows the real preview and both subjects; "now" sends no time', async () => {
    const { ui, log } = modal();
    await ui.findByText('[פרסומת] אחר');
    ui.getByText('[פרסומת] מבצע');
    assert.ok(ui.container.ownerDocument.querySelector(`iframe[src^="/api/broadcasts/${B}/preview"]`));
    await waitFor(() => assert.equal(button(ui, he.composer.send).hasAttribute('disabled'), false));
    fireEvent.click(button(ui, he.composer.send));
    await waitFor(() => assert.equal(calls(log, 'POST', `/api/broadcasts/${B}/schedule`).length, 1));
    assert.equal('at' in calls(log, 'POST', `/api/broadcasts/${B}/schedule`)[0]!.body!, false);
  });

  it('a date and time are read as Jerusalem time; a past moment cannot be sent', async () => {
    const { ui, log } = modal();
    fireEvent.click(await ui.findByRole('radio', { name: heD.schedule.later }));
    fireEvent.change(ui.getByLabelText(heD.schedule.date), { target: { value: '2020-01-01' } });
    ui.getByRole('alert');
    assert.equal(button(ui, heD.schedule.confirm).hasAttribute('disabled'), true);
    const next = new Date(Date.now() + 40 * 86_400_000).toISOString().slice(0, 10);
    fireEvent.change(ui.getByLabelText(heD.schedule.date), { target: { value: next } });
    fireEvent.change(ui.getByLabelText(heD.schedule.time), { target: { value: '20:15' } });
    await waitFor(() => assert.equal(button(ui, heD.schedule.confirm).hasAttribute('disabled'), false));
    fireEvent.click(button(ui, heD.schedule.confirm));
    await waitFor(() => assert.equal(calls(log, 'POST', `/api/broadcasts/${B}/schedule`).length, 1));
    const at = calls(log, 'POST', `/api/broadcasts/${B}/schedule`)[0]!.body!['at'] as string;
    const wall = new Intl.DateTimeFormat('en-GB', { timeZone: 'Asia/Jerusalem', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }).format(new Date(at));
    assert.equal(wall, '20:15');
  });

  it('lists as text what a named preview hides: preheader, reply subjects, long name fallbacks', async () => {
    const long = 'כל מי שאוהב מאפים טריים בבוקר';
    const { ui } = modal({
      subjectB: null,
      design: { ...stored, preheader: 'הצצה סודית', blocks: [
        block('t', 'text', { text: `שלום {שם|${long}}, {שם|חברים}`, align: 'start', size: 'normal' }),
        block('b', 'button', { label: 'להזמנה', action: 'reply', url: '', replySubject: 'אני רוצה להזמין', style: 'solid' }),
      ] as EmailDesign['blocks'] },
    });
    await ui.findByText(heD.schedule.unseenTitle);
    const shown = ui.baseElement.querySelector('.review-unseen')!.textContent!;
    for (const words of ['הצצה סודית', 'אני רוצה להזמין', long]) assert.ok(shown.includes(words), words);
    assert.equal(shown.includes('חברים'), false, 'a short fallback is not listed');
  });

  it('a rest window is worded as scheduling only', async () => {
    const { ui } = modal({ restUntil: '2027-01-02T17:00:00Z' });
    const line = await ui.findByText(/הדיוורים ממתינים/);
    assert.equal(/אסור|מותר|הלכ|צאת השבת/.test(line.textContent!), false);
  });
});
