/** The blocks made of rows: a price list, facts, steps, numbers. One small form for each row, with order, add and remove. */
import { useEffect, useRef, useState } from 'react';
import { Button, TextField } from '../primitives.tsx';
import { IconDown, IconPlus, IconRemove, IconUp } from './icons.tsx';
import { RichTextField } from './RichTextField.tsx';
import type { BlockError } from './BlockFields.tsx';
import { designer as he } from '../../i18n/index.ts';
import type { DesignBlock } from '../../lib/api.ts';
import { blockIssues, emptyRow, LIMITS, ROWS, rowSays, type RowsBlock } from '../../lib/design.ts';

type Row = Record<string, string>;

export function RowsFields({ block, onChange, error }: { block: RowsBlock; onChange: (next: DesignBlock) => void; error: BlockError | null }) {
  const [touched, setTouched] = useState<Record<string, boolean>>({});
  const root = useRef<HTMLDivElement>(null);
  /** Where the keyboard goes once the rows are drawn again: the row that was added or moved, or the button after a removal. */
  const goTo = useRef<string[]>([]);
  useEffect(() => {
    const at = goTo.current.map((s) => root.current?.querySelector<HTMLElement>(`${s}:not([disabled])`)).find((el) => el);
    goTo.current = [];
    at?.focus();
  });
  const { fields, max } = ROWS[block.type];
  const words = he.ROW_WORDS[block.type];
  const rows: readonly Row[] = block.rows;
  const issues = blockIssues(block);
  const set = (next: readonly Row[]) => onChange({ ...block, rows: next } as DesignBlock);
  const err = (i: number, key: string): string | null => {
    // The server counts the rows it was sent: those with something in them.
    if (error && rowSays(rows[i]!) && error.field === `rows.${rows.slice(0, i).filter(rowSays).length}.${key}`) return error.message;
    const field = `rows.${i}.${key}`;
    return touched[field] && issues.some((x) => x.field === field) ? he.issues.required : null;
  };
  const move = (i: number, by: 1 | -1) => {
    const next = [...rows]; [next[i], next[i + by]] = [next[i + by]!, next[i]!];
    // The same button of the row that moved; at an end it is off, so the other one.
    goTo.current = (by === 1 ? ['down', 'up'] : ['up', 'down']).map((way) => `[data-row="${i + by}"] [data-row-${way}]`);
    setTouched({}); set(next);
  };
  const remove = (i: number) => { goTo.current = ['[data-row-add]']; setTouched({}); set(rows.filter((_r, j) => j !== i)); };
  const add = () => { goTo.current = [`[data-row="${rows.length}"] input`]; set([...rows, emptyRow(block.type)]); };

  return (
    <div className="rows-fields" ref={root}>
      {'title' in block ? (
        <TextField label={he.fields.rowsTitle} value={block.title} maxLength={LIMITS.short} error={error?.field === 'title' ? error.message : null}
          onChange={(e) => onChange({ ...block, title: e.currentTarget.value } as DesignBlock)} />
      ) : null}
      {rows.map((r, i) => (
        <fieldset key={i} className={`row-fields row-fields--${block.type}`} data-row={i}>
          <legend>{words.row(i + 1)}</legend>
          <div className="row-fields__inputs">
            {fields.map(([key, limit]) => {
              const label = (words.fields as Row)[key]!;
              const common = { label, value: r[key]!, maxLength: limit, error: err(i, key), onBlur: () => setTouched((t) => ({ ...t, [`rows.${i}.${key}`]: true })) };
              const change = (v: string) => set(rows.map((x, j) => (j === i ? { ...x, [key]: v } : x)));
              return block.type === 'steps' && key === 'text'
                ? <RichTextField key={key} {...common} rows={2} onChange={change} />
                : <TextField key={key} {...common} onChange={(e) => change(e.currentTarget.value)} />;
            })}
          </div>
          <div className="row-fields__actions">
            <button type="button" className="icon-btn" data-row-up disabled={i === 0} aria-label={`${he.editor.up}: ${words.row(i + 1)}`} title={he.editor.up} onClick={() => move(i, -1)}><IconUp /></button>
            <button type="button" className="icon-btn" data-row-down disabled={i === rows.length - 1} aria-label={`${he.editor.down}: ${words.row(i + 1)}`} title={he.editor.down} onClick={() => move(i, 1)}><IconDown /></button>
            <button type="button" className="icon-btn icon-btn--danger" disabled={rows.length === 1} aria-label={`${he.editor.remove}: ${words.row(i + 1)}`} title={he.editor.remove} onClick={() => remove(i)}><IconRemove /></button>
          </div>
        </fieldset>
      ))}
      {error?.field === 'rows' ? <p className="field__error" role="alert">{error.message}</p> : null}
      {rows.length >= max ? <p className="footnote">{he.fields.rowsFull(max)}</p>
        : <div><Button variant="secondary" size="sm" icon={<IconPlus />} data-row-add onClick={add}>{words.add}</Button></div>}
    </div>
  );
}
