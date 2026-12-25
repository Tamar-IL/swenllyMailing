/**
 * apps/web/src/lib/errorFocus.ts — after a press, the owner is taken to what is wrong.
 *
 * A tall dialog has its button at the bottom and the bad field at the top, out of sight: the press looks dead. So once a
 * button is pressed (or Enter), the first error that comes up is scrolled into view and takes the focus: its field, so it
 * can be corrected at once and is read out with its sentence, or the sentence itself when it belongs to no field. The same
 * press failing the same way changes nothing on the page, so that is looked for as well.
 *
 * What counts as an error is what the shared parts already say: `aria-invalid`, `role="alert"`, `.field__error`. An error
 * nobody pressed for (one that comes while typing, a list that did not load) moves nothing, and neither does one that
 * arrives after the owner went on writing.
 */
const ERRORS = '[aria-invalid="true"], [role="alert"], .field__error';
const CONTROL = 'input:not([type="hidden"]):not([disabled]), select:not([disabled]), textarea:not([disabled])';

const errorsIn = (root: Element): HTMLElement[] => [...root.querySelectorAll<HTMLElement>(ERRORS)];
const says = (el: Element): string => el.textContent ?? '';

function show(error: HTMLElement): void {
  const field = error.closest('.field');
  const control = error.matches(CONTROL) ? error : field?.querySelector<HTMLElement>(CONTROL) ?? null;
  const target = control ?? error;
  if (!control && !target.hasAttribute('tabindex')) target.tabIndex = -1;
  target.focus({ preventScroll: true });
  // The field with its sentence, not only the box. The middle, because a dialog may keep its buttons over its bottom edge.
  (field ?? target).scrollIntoView?.({ block: 'center' });
}

/** Watches one dialog until the returned function is called. */
export function followErrors(root: HTMLElement): () => void {
  let pressed: { before: Map<Element, string>; again: boolean } | null = null;
  let timer: ReturnType<typeof setTimeout> | undefined;

  const look = () => {
    if (!pressed) return;
    const { before, again } = pressed;
    const now = errorsIn(root);
    const found = now.find((el) => before.get(el) !== says(el)) ?? (again && !root.querySelector('[aria-busy="true"]') ? now[0] : undefined);
    if (!found) return;
    pressed = null;
    show(found);
  };
  const press = (again: boolean) => {
    pressed = { before: new Map(errorsIn(root).map((el) => [el, says(el)])), again };
    clearTimeout(timer);
    timer = setTimeout(look, 0);
  };

  const onClick = (e: Event) => {
    const button = (e.target as Element).closest?.('button');
    if (button) press(button.type === 'submit' || (button.classList.contains('btn--primary') && button.closest('.modal__footer') !== null));
  };
  const onKey = (e: KeyboardEvent) => { if (e.key === 'Enter' && (e.target as Element).matches?.('input')) press(true); };
  const writing = () => { pressed = null; };

  // Captured, so the errors are counted before the press is answered.
  root.addEventListener('click', onClick, true);
  root.addEventListener('keydown', onKey, true);
  root.addEventListener('input', writing, true);
  const observer = new MutationObserver(look);
  observer.observe(root, { subtree: true, childList: true, characterData: true, attributes: true, attributeFilter: ['aria-invalid', 'aria-busy'] });
  return () => {
    observer.disconnect(); clearTimeout(timer);
    root.removeEventListener('click', onClick, true);
    root.removeEventListener('keydown', onKey, true);
    root.removeEventListener('input', writing, true);
  };
}
