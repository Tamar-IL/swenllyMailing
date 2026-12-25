/**
 * The block editor. Every action has a keyboard path (buttons; the drag handle also answers the arrow
 * keys), every change is undoable, and nothing here talks to the server: the screen owns saving.
 */
import { useCallback, useEffect, useId, useRef, useState, type KeyboardEvent as ReactKeyboardEvent, type PointerEvent as ReactPointerEvent } from 'react';
import { Button, Modal } from '../primitives.tsx';
import { AudienceSelect, BlockFields, type BlockError } from './BlockFields.tsx';
import { FilePickerDialog } from './FilePickerDialog.tsx';
import { fileFacts } from './fileFacts.ts';
import { ThemePanel } from './ThemePanel.tsx';
import { BlockIcon, IconDown, IconDuplicate, IconGrip, IconPlus, IconRedo, IconRemove, IconUndo, IconUp } from './icons.tsx';
import { designer as he } from '../../i18n/index.ts';
import { pictures as hp } from '../../i18n/index.ts';
import { designPictures, MESSAGE_BYTES } from '../../lib/pictures.ts';
import { formatBytes } from '../../lib/format.ts';
import { useBrand } from './useBrand.ts';
import type { BlockType, DesignBlock, GroupView } from '../../lib/api.ts';
import {
  addBlock, blockIssues, blockSummary, duplicateBlock, emptyDesign, LIMITS, moveBlock, newBlock, newId, removeBlock, updateBlock,
} from '../../lib/design.ts';
import { useToast } from '../../lib/hooks.tsx';
import type { DesignHistory } from './useDesignHistory.ts';

const UNDO_VISIBLE_MS = 10_000;

/** "Take me to these words": the same words asked for again go to the next place that has them. */
export type Jump = { text: string; n: number };
/** Each place a design has these words, as its block and how many of them stand before it there. */
function placesOf(blocks: readonly DesignBlock[], text: string): { id: string; nth: number }[] {
  const count = (v: unknown): number => (typeof v === 'string' ? (holds(v, text) ? 1 : 0) : Array.isArray(v) ? v.reduce((n: number, x) => n + count(x), 0)
    : v !== null && typeof v === 'object' ? Object.values(v).reduce((n: number, x) => n + count(x), 0) : 0);
  return blocks.flatMap((b) => { const { id, type: _t, ...said } = b; return Array.from({ length: count(said) }, (_x, nth) => ({ id, nth })); });
}
/** The check may point at a little more than one field holds: its line of the message. */
const holds = (field: string, text: string): boolean => field.includes(text) || (field.trim().length > 3 && text.includes(field.replace(/\*\*|__|\^\^|==/g, '').trim()));

export function DesignEditor({
  history, groups, errors = {}, disabled = false, templateMode = false, jump = null, onOpenGallery,
}: {
  history: DesignHistory;
  groups: GroupView[];
  /** Server refusals by block id. */
  errors?: Record<string, BlockError>;
  disabled?: boolean;
  /** A template carries no file and no group condition. */
  templateMode?: boolean;
  jump?: Jump | null;
  onOpenGallery: () => void;
}) {
  const toast = useToast();
  const { design, set } = history;
  const { answer: brand, look } = useBrand();
  const carried = designPictures(design);
  const bytes = carried.reduce((n, p) => n + p.bytes, 0);
  const blocks = design?.blocks ?? [];
  const [openId, setOpenId] = useState<string | null>(null);
  /** `null` = closed; otherwise where the new block goes. */
  const [adding, setAdding] = useState<number | null>(null);
  const [fileAt, setFileAt] = useState<number | null>(null);
  const [removed, setRemoved] = useState<{ block: DesignBlock; index: number } | null>(null);
  const [announce, setAnnounce] = useState('');
  const [focus, setFocus] = useState<{ id: string; target: 'field' | 'up' | 'down' | 'toggle' | 'grip'; words?: { text: string; nth: number } } | { id: null; target: 'add' } | null>(null);
  const [drag, setDrag] = useState<{ id: string; over: number } | null>(null);
  const list = useRef<HTMLOListElement>(null);
  const root = useRef<HTMLDivElement>(null);

  // Focus follows the block the owner just acted on, after the list has re-rendered.
  useEffect(() => {
    if (!focus) return;
    setFocus(null);
    if (focus.id === null) { root.current?.querySelector<HTMLElement>('[data-add]')?.focus(); return; }
    const card = list.current?.querySelector<HTMLElement>(`[data-block="${focus.id}"]`);
    if (!card) return;
    const toggle = card.querySelector<HTMLElement>('[data-toggle]');
    let el = focus.target === 'field' ? card.querySelector<HTMLElement>('.dblock__body input, .dblock__body textarea, .dblock__body select')
      : card.querySelector<HTMLElement>(`[data-${focus.target}]`);
    if (focus.words) {
      const { text, nth } = focus.words;
      const fields = [...card.querySelectorAll<HTMLInputElement | HTMLTextAreaElement>('.dblock__body input:not([type=checkbox]):not([type=radio]), .dblock__body textarea')].filter((f) => holds(f.value, text));
      const field = fields[Math.min(nth, fields.length - 1)];
      if (field) {
        field.focus(); field.scrollIntoView?.({ block: 'center' });
        const from = field.value.indexOf(text);
        if (from >= 0) field.setSelectionRange(from, from + text.length); else field.select();
        return;
      }
    }
    // A button that just became disabled cannot hold focus: its opposite takes it.
    if (el && (el as HTMLButtonElement).disabled) el = card.querySelector<HTMLElement>(focus.target === 'up' ? '[data-down]' : '[data-up]');
    (el ?? toggle)?.focus();
  }, [focus]);

  const jumped = useRef({ text: '', at: -1 });
  useEffect(() => {
    if (!jump) return;
    const places = placesOf(history.designRef.current?.blocks ?? [], jump.text);
    if (places.length === 0) { toast(he.editor.wordsGone); return; }
    const at = jumped.current.text === jump.text ? (jumped.current.at + 1) % places.length : 0;
    jumped.current = { text: jump.text, at };
    const { id, nth } = places[at]!;
    setOpenId(id); setFocus({ id, target: 'field', words: { text: jump.text, nth } });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [jump]);

  useEffect(() => {
    if (!removed) return undefined;
    const t = setTimeout(() => setRemoved(null), UNDO_VISIBLE_MS);
    return () => clearTimeout(t);
  }, [removed]);

  const closeMenu = useCallback(() => setAdding(null), []);
  const closeFiles = useCallback(() => setFileAt(null), []);

  const insert = (block: DesignBlock, at: number) => {
    set(addBlock(history.designRef.current ?? emptyDesign(look), block, at));
    setOpenId(block.id);
    setFocus({ id: block.id, target: 'field' });
  };
  const choose = (type: BlockType) => {
    const at = adding ?? blocks.length;
    setAdding(null);
    if (type === 'file') setFileAt(at); else insert(newBlock(type), at);
  };
  const pickFile = async (fileId: string) => {
    const at = fileAt ?? blocks.length;
    try {
      const facts = await fileFacts(fileId);
      if (!facts) { toast(he.issues.fileUnavailable); return; }
      setFileAt(null);
      insert(newBlock('file', facts), at);
    } catch { toast(he.issues.fileUnavailable); }
  };

  const move = (id: string, to: number, target: 'up' | 'down' | 'grip') => {
    if (!design || to < 0 || to >= blocks.length) return;
    set(moveBlock(design, id, to));
    setAnnounce(he.editor.moved(to + 1, blocks.length));
    setFocus({ id, target });
  };
  const duplicate = (id: string) => {
    if (!design || blocks.length >= LIMITS.blocks) return;
    const copy = newId();
    set(duplicateBlock(design, id, copy));
    setOpenId(copy);
    setAnnounce(he.editor.duplicated);
    setFocus({ id: copy, target: 'toggle' });
  };
  const remove = (block: DesignBlock, index: number) => {
    if (!design) return;
    set(removeBlock(design, block.id));
    setRemoved({ block, index });
    const next = blocks[index + 1] ?? blocks[index - 1];
    setFocus(next ? { id: next.id, target: 'toggle' } : { id: null, target: 'add' });
  };
  const restore = () => {
    if (!removed) return;
    set(addBlock(history.designRef.current ?? emptyDesign(look), removed.block, removed.index));
    setFocus({ id: removed.block.id, target: 'toggle' });
    setRemoved(null);
  };

  // ---- pointer drag: the list is measured as the pointer moves; the drop is one ordinary move ------
  const startDrag = (e: ReactPointerEvent, id: string) => {
    if (e.button !== 0 || !design) return;
    e.preventDefault();
    const cards = () => [...(list.current?.querySelectorAll<HTMLElement>('[data-block]') ?? [])];
    let over = blocks.findIndex((b) => b.id === id);
    const at = (y: number) => cards().filter((c) => c.getAttribute('data-block') !== id)
      .filter((c) => { const r = c.getBoundingClientRect(); return y > r.top + r.height / 2; }).length;
    const onMove = (ev: PointerEvent) => {
      over = at(ev.clientY);
      setDrag({ id, over });
      const edge = 80;
      if (ev.clientY < edge) window.scrollBy?.(0, -14);
      else if (ev.clientY > (window.innerHeight || 0) - edge) window.scrollBy?.(0, 14);
    };
    const end = (commit: boolean) => {
      window.removeEventListener('pointermove', onMove);
      window.removeEventListener('pointerup', onUp);
      window.removeEventListener('pointercancel', onCancel);
      window.removeEventListener('keydown', onKey, true);
      setDrag(null);
      if (commit) move(id, over, 'grip');
    };
    const onUp = () => end(true);
    const onCancel = () => end(false);
    const onKey = (ev: KeyboardEvent) => { if (ev.key === 'Escape') { ev.preventDefault(); end(false); } };
    window.addEventListener('pointermove', onMove);
    window.addEventListener('pointerup', onUp);
    window.addEventListener('pointercancel', onCancel);
    window.addEventListener('keydown', onKey, true);
    setDrag({ id, over });
  };

  const onKeyDown = (e: ReactKeyboardEvent) => {
    if (!(e.ctrlKey || e.metaKey) || e.altKey) return;
    const k = e.key.toLowerCase();
    if (k === 'z' && !e.shiftKey) { e.preventDefault(); history.undo(); }
    else if ((k === 'z' && e.shiftKey) || k === 'y') { e.preventDefault(); history.redo(); }
  };

  const groupName = (id: string) => groups.find((g) => g.id === id)?.name ?? he.fields.audienceGone;
  const full = blocks.length >= LIMITS.blocks;
  /** Where the drop line goes, in the list as it looks while dragging. */
  const others = drag ? blocks.filter((b) => b.id !== drag.id) : [];
  const dropBefore = drag ? others[drag.over]?.id ?? 'end' : null;

  return (
    <div className="deditor" ref={root} onKeyDown={onKeyDown}>
      <fieldset className="deditor__fields" disabled={disabled}>
        <legend className="visually-hidden">{he.editor.region}</legend>

        <div className="deditor__bar" role="group" aria-label={he.editor.toolbarHistory}>
          <button type="button" className="tool-btn" onClick={history.undo} disabled={!history.canUndo} aria-keyshortcuts="Control+Z">
            <IconUndo /><span>{he.editor.undo}</span>
          </button>
          <button type="button" className="tool-btn" onClick={history.redo} disabled={!history.canRedo} aria-keyshortcuts="Control+Shift+Z">
            <IconRedo /><span>{he.editor.redo}</span>
          </button>
          <button type="button" className="tool-btn deditor__gallery" onClick={onOpenGallery}>{he.gallery.open}</button>
        </div>

        {design ? <ThemePanel design={design} brand={brand} onChange={(next, key) => set(next, key)} /> : null}

        {carried.length > 0 ? (
          <div className={`picture-weight${bytes > MESSAGE_BYTES ? ' is-over' : ''}`}>
            <span>{hp.weight.line(formatBytes(bytes), formatBytes(MESSAGE_BYTES))}</span>
            <progress max={MESSAGE_BYTES} value={Math.min(bytes, MESSAGE_BYTES)} aria-label={hp.weight.line(formatBytes(bytes), formatBytes(MESSAGE_BYTES))} />
            {bytes > MESSAGE_BYTES ? <p role="alert">{hp.weight.over}</p> : null}
          </div>
        ) : null}

        {blocks.length === 0 ? (
          <div className="start-card">
            <h2>{he.editor.emptyTitle}</h2>
            <p>{he.editor.emptyBody}</p>
            <div className="start-card__actions">
              <Button variant="primary" onClick={onOpenGallery}>{he.editor.fromGallery}</Button>
              <Button variant="secondary" data-add onClick={() => { if (!design) set(emptyDesign(look)); setAdding(0); }}>{he.editor.blank}</Button>
            </div>
          </div>
        ) : null}

        <ol className="dblocks" ref={list}>
          {blocks.map((b, i) => {
            const open = openId === b.id;
            const meta = he.BLOCKS[b.type];
            const name = `${meta.name}, ${i + 1}`;
            const summary = blockSummary(b);
            const incomplete = blockIssues(b).length > 0;
            const error = errors[b.id] ?? null;
            const bodyId = `block-${b.id}`;
            return (
              <li
                key={b.id} data-block={b.id}
                className={['dblock', open ? 'is-open' : null, error ? 'has-error' : null, drag?.id === b.id ? 'is-dragged' : null,
                  dropBefore === b.id ? 'drop-before' : null, dropBefore === 'end' && i === blocks.length - 1 ? 'drop-after' : null].filter(Boolean).join(' ')}
              >
                <div className="dblock__head">
                  <button
                    type="button" className="icon-btn dblock__grip" data-grip aria-label={`${he.editor.drag}: ${name}`}
                    onPointerDown={(e) => startDrag(e, b.id)}
                    onKeyDown={(e) => {
                      if (e.key === 'ArrowUp') { e.preventDefault(); move(b.id, i - 1, 'grip'); }
                      if (e.key === 'ArrowDown') { e.preventDefault(); move(b.id, i + 1, 'grip'); }
                    }}
                  ><IconGrip /></button>
                  <button type="button" className="dblock__toggle" data-toggle aria-expanded={open} aria-controls={open ? bodyId : undefined} onClick={() => setOpenId(open ? null : b.id)}>
                    <span className="dblock__icon"><BlockIcon type={b.type} /></span>
                    <span className="dblock__text">
                      <span className="dblock__name">{meta.name}</span>
                      {b.type === 'divider' || b.type === 'spacer' ? null
                        : <span className={`dblock__summary${summary ? '' : ' is-empty'}`} dir="auto">{summary || he.editor.emptySummary}</span>}
                      {b.showTo || incomplete ? (
                        <span className="dblock__tags">
                          {b.showTo ? <span className="dblock__tag">{(b.showTo.mode === 'in' ? he.editor.conditionalIn : he.editor.conditionalNot)(groupName(b.showTo.groupId))}</span> : null}
                          {incomplete ? <span className="dblock__tag dblock__tag--warn">{he.editor.needsMore}</span> : null}
                        </span>
                      ) : null}
                    </span>
                  </button>
                  <div className="dblock__actions">
                    <button type="button" className="icon-btn" data-up disabled={i === 0} aria-label={`${he.editor.up}: ${name}`} title={he.editor.up} onClick={() => move(b.id, i - 1, 'up')}><IconUp /></button>
                    <button type="button" className="icon-btn" data-down disabled={i === blocks.length - 1} aria-label={`${he.editor.down}: ${name}`} title={he.editor.down} onClick={() => move(b.id, i + 1, 'down')}><IconDown /></button>
                    <button type="button" className="icon-btn" disabled={full} aria-label={`${he.editor.duplicate}: ${name}`} title={he.editor.duplicate} onClick={() => duplicate(b.id)}><IconDuplicate /></button>
                    <button type="button" className="icon-btn icon-btn--danger" aria-label={`${he.editor.remove}: ${name}`} title={he.editor.remove} onClick={() => remove(b, i)}><IconRemove /></button>
                  </div>
                </div>
                {error && !open ? <p className="dblock__error" role="alert">{error.message}</p> : null}
                {open ? (
                  <div className="dblock__body" id={bodyId}>
                    {error && (error.field === '' || error.field === 'type') ? <p className="dblock__error" role="alert">{error.message}</p> : null}
                    <BlockFields block={b} error={error} onChange={(next) => set(updateBlock(history.designRef.current!, next), `block:${b.id}`)} />
                    {templateMode ? null : <AudienceSelect block={b} groups={groups} onChange={(next) => set(updateBlock(history.designRef.current!, next))} />}
                    {error?.field.startsWith('showTo') ? <p className="dblock__error" role="alert">{error.message}</p> : null}
                    <div>
                      <Button variant="quiet" size="sm" icon={<IconPlus />} onClick={() => setAdding(i + 1)} {...(full ? { disabled: true, disabledReason: he.editor.full } : {})}>{he.editor.addAfter}</Button>
                    </div>
                  </div>
                ) : null}
              </li>
            );
          })}
        </ol>

        {removed ? (
          <div className="undo-bar" role="status">
            <span>{he.editor.removed(he.BLOCKS[removed.block.type].name)}</span>
            <button type="button" className="btn btn--text btn--sm" onClick={restore}>{he.editor.undoRemove}</button>
          </div>
        ) : null}

        {blocks.length > 0 ? (
          full ? <p className="footnote">{he.editor.full}</p> : (
            <button type="button" className="add-block" data-add onClick={() => setAdding(blocks.length)}><IconPlus />{he.editor.add}</button>
          )
        ) : null}
        <p className="visually-hidden" aria-live="polite">{announce}</p>
      </fieldset>

      <Modal open={adding !== null} title={he.editor.addTitle} width={640} onClose={closeMenu} footer={<Button variant="secondary" onClick={closeMenu}>{he.editor.close}</Button>}>
        {he.MENU_GROUPS.map((g) => (
          <MenuGroup key={g.title} title={g.title} types={templateMode ? g.types.filter((t) => t !== 'file') : g.types} onChoose={choose} />
        ))}
      </Modal>
      <FilePickerDialog open={fileAt !== null} onClose={closeFiles} onPick={(id) => void pickFile(id)} />
    </div>
  );
}

function MenuGroup({ title, types, onChoose }: { title: string; types: BlockType[]; onChoose: (t: BlockType) => void }) {
  const id = useId();
  return (
    <section aria-labelledby={id} className="block-menu">
      <h4 id={id}>{title}</h4>
      <div className="block-menu__grid">
        {types.map((t) => (
          <button key={t} type="button" className="block-menu__item" data-type={t} onClick={() => onChoose(t)}>
            <span className="block-menu__icon"><BlockIcon type={t} size={24} /></span>
            <span className="block-menu__name">{he.BLOCKS[t].name}</span>
            <span className="block-menu__purpose">{he.BLOCKS[t].purpose}</span>
          </button>
        ))}
      </div>
    </section>
  );
}

