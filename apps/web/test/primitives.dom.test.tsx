import { rtl, React } from './helpers/dom.tsx';
import { afterEach, it } from 'node:test';
import assert from 'node:assert/strict';
import { Modal } from '../src/components/primitives.tsx';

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
