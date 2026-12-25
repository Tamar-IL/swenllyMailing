import { rtl, React } from './helpers/dom.tsx';
import { afterEach, it } from 'node:test';
import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { Button, Modal, TextField } from '../src/components/primitives.tsx';

afterEach(() => rtl.cleanup());

it('a dialog keeps the focus where the owner is typing when its parent renders again, and Escape calls the newest onClose', () => {
  const closed: string[] = [];
  const Page = ({ n }: { n: string }) => (
    <Modal open footer={null} title="כותרת" onClose={() => closed.push(n)}><input aria-label="a" /><input aria-label="b" /></Modal>
  );
  const view = rtl.render(<Page n="first" />);
  const second = rtl.screen.getByLabelText('b');
  rtl.act(() => second.focus());
  view.rerender(<Page n="second" />);
  assert.equal(document.activeElement, second as unknown as Element);
  rtl.fireEvent.keyDown(document, { key: 'Escape' });
  assert.deepEqual(closed, ['second']);
  void React;
});

/** A tall dialog: the field first, its button last. `late`: the server is the one that refuses. */
function Tall({ late = false }: { late?: boolean }) {
  const [name, setName] = React.useState('');
  const [error, setError] = React.useState<string | null>(null);
  const [refused, setRefused] = React.useState<string | null>(null);
  const [busy, setBusy] = React.useState(false);
  const go = async () => {
    if (!late) { setError('חסר שם'); return; }
    setBusy(true); setRefused(null);
    await new Promise((r) => setTimeout(r, 20));
    setBusy(false); setRefused('לא הצלחנו');
  };
  return (
    <Modal open title="כותרת" onClose={() => {}} footer={<><Button>ביטול</Button><Button variant="primary" loading={busy} onClick={() => void go()}>שמירה</Button></>}>
      <TextField label="הערה" value="" onChange={() => {}} />
      <TextField label="שם" value={name} error={error} onChange={(e) => { setName(e.currentTarget.value); if (e.currentTarget.value === 'x') setError('לא טוב'); }} />
      {refused ? <p role="alert">{refused}</p> : null}
    </Modal>
  );
}
const settled = () => rtl.act(() => new Promise<void>((r) => { setTimeout(r, 60); }));
/** Compared by hand: printing two whole pages on a failure takes all the memory there is. */
const focusIsOn = (el: unknown) => assert.ok(document.activeElement === el, `the focus is on ${document.activeElement?.outerHTML.slice(0, 120)}`);

it('an error after a press in a dialog is brought into view and takes the focus, and again when the same press fails the same way', async () => {
  const seen: Element[] = [];
  const proto = HTMLElement.prototype as unknown as { scrollIntoView: (this: Element) => void }, was = proto.scrollIntoView;
  proto.scrollIntoView = function scrolled(this: Element) { seen.push(this); };
  try {
    rtl.render(<Tall />);
    const save = rtl.screen.getByRole('button', { name: 'שמירה' }), field = rtl.screen.getByLabelText('שם');
    for (const press of [1, 2]) {
      save.focus();
      rtl.fireEvent.click(save); await settled();
      focusIsOn(field);
      assert.equal(seen.length, press);
      assert.ok(seen.at(-1)!.contains(rtl.screen.getByRole('alert') as never), 'the sentence itself is in view, not only the field');
    }
  } finally { proto.scrollIntoView = was; }
});

it('a refusal that belongs to no field takes the focus itself, each time, but never from somebody who went on typing', async () => {
  rtl.render(<Tall late />);
  const save = rtl.screen.getByRole('button', { name: 'שמירה' });
  for (const _ of [1, 2]) { save.focus(); rtl.fireEvent.click(save); await settled(); focusIsOn(rtl.screen.getByRole('alert')); }
  const field = rtl.screen.getByLabelText('שם');
  rtl.fireEvent.click(save); field.focus(); rtl.fireEvent.input(field, { target: { value: 'א' } }); await settled();
  assert.ok(rtl.screen.getByRole('alert')); focusIsOn(field);
});

it('an error that comes up while typing does not move anything', async () => {
  rtl.render(<Tall />);
  const other = rtl.screen.getByLabelText('הערה'), field = rtl.screen.getByLabelText('שם');
  other.focus();
  rtl.fireEvent.input(field, { target: { value: 'x' } }); await settled();
  assert.ok(rtl.screen.getByRole('alert')); focusIsOn(other);
});

it('every dialog is the shared one, and every error in a strip is marked as one, so a press always leads to it', () => {
  const src = resolve(import.meta.dirname, '../src');
  const files = readdirSync(src, { recursive: true, encoding: 'utf8' }).filter((f) => f.endsWith('.tsx'));
  const read = (f: string) => readFileSync(join(src, f), 'utf8');
  assert.deepEqual(files.filter((f) => /(?<!\[)role="(alert)?dialog"|<dialog/.test(read(f))).sort(), ['components/primitives.tsx', 'components/shell/Popover.tsx']);
  const unmarked = files.flatMap((f) => [...read(f).matchAll(/\{(\w*[eE]rror) \? <InfoStrip[^>]*>\{?(?!<p role="alert")[^\n]*/g)].map((m) => `${f}: ${m[0]}`));
  assert.deepEqual(unmarked, []);
});
