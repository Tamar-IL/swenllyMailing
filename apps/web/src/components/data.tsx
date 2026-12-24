/**
 * apps/web/src/components/data.tsx — tabs, filter chips, and the table that becomes a stacked
 * list on a phone. Visual §4.6, §4.9.
 *
 * THE MOBILE RULE, and it is a bidi rule wearing a layout costume (§4.9):
 *
 *   > Do not horizontally scroll a table on a phone in this product — the primary column is an
 *   > LTR address and horizontal scrolling an RTL page with an LTR cell is where bidi bugs become
 *   > user-visible.
 *
 * So `<DataTable>` renders the same rows twice: a real `<table>` for pointer widths, and a
 * stacked `label · value` list under 768px. Both come from ONE column definition, so they cannot
 * describe different data — which is the failure mode of hand-writing a "mobile view".
 *
 * Other §4.9 rules encoded here rather than trusted to CSS review: no zebra striping, no vertical
 * rules, every cell `text-align: start` INCLUDING numeric ones (with `tabular-nums` doing the
 * digit alignment — §14.2's judgment call), and row actions always rendered, never hover-only.
 */
import type { ReactNode } from 'react';

// ---------------------------------------------------------------------------------------------
// Tabs (§4.6)
// ---------------------------------------------------------------------------------------------

export type TabItem<K extends string> = {
  key: K;
  label: string;
  /**
   * Rendered as part of the label — `פעילים (128)` reads as one thing, not as a floating badge.
   * `undefined` is a meaningful value and not just an omission: a tab whose count is not known
   * shows no count, which is honest. A zero shown for an unknown would be a wrong number, and
   * this product's whole thesis is that the numbers are true.
   */
  count?: number | undefined;
};

export function Tabs<K extends string>({
  items, active, onSelect, ariaLabel,
}: { items: TabItem<K>[]; active: K; onSelect: (key: K) => void; ariaLabel: string }) {
  return (
    <div className="tabs" role="tablist" aria-label={ariaLabel}>
      {items.map((item) => (
        <button
          key={item.key}
          type="button"
          role="tab"
          aria-selected={item.key === active}
          className={`tab${item.key === active ? ' is-active' : ''}`}
          onClick={() => onSelect(item.key)}
        >
          <span>{item.label}</span>
          {item.count !== undefined
            ? <span className="tab__count num">{item.count}</span>
            : null}
        </button>
      ))}
    </div>
  );
}

/** The feed's filter chips are the tab component at chip size, not a separate control (§4.5). */
export function FilterChips<K extends string>({
  items, active, onSelect, ariaLabel,
}: { items: TabItem<K>[]; active: K; onSelect: (key: K) => void; ariaLabel: string }) {
  return (
    <div className="tabs tabs--chips" role="tablist" aria-label={ariaLabel}>
      {items.map((item) => (
        <button
          key={item.key} type="button" role="tab"
          aria-selected={item.key === active}
          className={`tab tab--chip${item.key === active ? ' is-active' : ''}`}
          onClick={() => onSelect(item.key)}
        >
          {item.label}
        </button>
      ))}
    </div>
  );
}

/** An action-needed badge on a nav item: a bordered box with a NUMBER, never a bare red dot. */
export function NavBadge({ count }: { count: number }) {
  if (count <= 0) return null;
  return <span className="nav-badge num">{count}</span>;
}

// ---------------------------------------------------------------------------------------------
// DataTable (§4.9)
// ---------------------------------------------------------------------------------------------

export type Column<Row> = {
  key: string;
  header: string;
  /** The cell. Return an element; bidi isolation is the caller's job via `<Machine>` etc. */
  cell: (row: Row) => ReactNode;
  /** The one column that identifies the row — first on desktop, the headline on mobile. */
  primary?: boolean;
  /** Hidden in the stacked view (a status chip renders under the headline instead). */
  stackedAs?: 'headline' | 'beneath' | 'pair' | 'hidden';
};

export type DataTableProps<Row> = {
  columns: Column<Row>[];
  rows: Row[];
  rowKey: (row: Row) => string;
  /** Row actions live in the row, always rendered — hover does not exist on a phone (§4.9). */
  actions?: (row: Row) => ReactNode;
  onRowClick?: (row: Row) => void;
  caption: string;
  /** A checkbox per row, and one for every row shown. Its state lives with the caller. */
  selection?: RowSelection<Row> | undefined;
};
export type RowSelection<Row> = {
  isSelected: (row: Row) => boolean; onToggle: (row: Row, on: boolean) => void; label: (row: Row) => string;
  allSelected: boolean; onToggleAll: (on: boolean) => void; allLabel: string;
};

export function DataTable<Row>({
  columns, rows, rowKey, actions, onRowClick, caption, selection,
}: DataTableProps<Row>) {
  const box = (row: Row) => (selection ? (
    <label className="row-check">
      <input type="checkbox" checked={selection.isSelected(row)} aria-label={selection.label(row)} onChange={(e) => selection.onToggle(row, e.currentTarget.checked)} />
    </label>
  ) : null);
  const allBox = selection ? (
    <input type="checkbox" checked={selection.allSelected} aria-label={selection.allLabel} onChange={(e) => selection.onToggleAll(e.currentTarget.checked)} />
  ) : null;
  const headline = columns.find((c) => c.stackedAs === 'headline') ?? columns.find((c) => c.primary) ?? columns[0]!;
  const beneath = columns.filter((c) => c.stackedAs === 'beneath');
  const pairs = columns.filter(
    (c) => c !== headline && c.stackedAs !== 'beneath' && c.stackedAs !== 'hidden');

  return (
    <>
      <table className="table">
        <caption className="visually-hidden">{caption}</caption>
        <thead>
          <tr>
            {selection ? <td className="table__check"><label className="row-check">{allBox}</label></td> : null}
            {columns.map((c) => <th key={c.key} scope="col">{c.header}</th>)}
            {actions ? <th scope="col"><span className="visually-hidden">{caption}</span></th> : null}
          </tr>
        </thead>
        <tbody>
          {rows.map((row) => (
            <tr
              key={rowKey(row)}
              className={[onRowClick ? 'is-clickable' : null, selection?.isSelected(row) ? 'is-selected' : null].filter(Boolean).join(' ') || undefined}
              onClick={onRowClick ? () => onRowClick(row) : undefined}
            >
              {selection ? <td className="table__check" onClick={(e) => e.stopPropagation()}>{box(row)}</td> : null}
              {columns.map((c) => <td key={c.key}>{c.cell(row)}</td>)}
              {actions ? (
                // `stopPropagation` so a row action does not also navigate.
                <td className="table__actions" onClick={(e) => e.stopPropagation()}>{actions(row)}</td>
              ) : null}
            </tr>
          ))}
        </tbody>
      </table>

      {/* The same rows, stacked. Column headers disappear; the labels come with the values. */}
      <ul className="stacked-list">
        {selection ? <li className="stacked-row stacked-row--all"><label className="row-check row-check--text">{allBox}<span aria-hidden>{selection.allLabel}</span></label></li> : null}
        {rows.map((row) => (
          <li key={rowKey(row)} className={`stacked-row${selection ? ' stacked-row--check' : ''}${selection?.isSelected(row) ? ' is-selected' : ''}`}>
            {box(row)}
            <div className="stacked-row__headline">{headline.cell(row)}</div>
            {beneath.map((c) => <div key={c.key} className="stacked-row__beneath">{c.cell(row)}</div>)}
            <dl className="stacked-row__pairs">
              {pairs.map((c) => (
                <div key={c.key} className="stacked-row__pair">
                  <dt>{c.header}</dt>
                  <dd>{c.cell(row)}</dd>
                </div>
              ))}
            </dl>
            {actions ? <div className="stacked-row__actions">{actions(row)}</div> : null}
          </li>
        ))}
      </ul>
    </>
  );
}

/**
 * A `label / value` grid — the certificate's pairs (§4.7), the send-confirmation modal's five
 * facts (§4.10), and the technical-verification strip. One component so the three cannot drift.
 */
export function PairGrid({ children, className }: { children: ReactNode; className?: string }) {
  return <dl className={['pairs', className].filter(Boolean).join(' ')}>{children}</dl>;
}

export function Pair({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className="pairs__row">
      <dt className="pairs__label">{label}</dt>
      <dd className="pairs__value">{children}</dd>
    </div>
  );
}

/** A collapsible disclosure. Height-only animation (§8 item 7); nothing moves on the inline axis. */
export function Disclosure({
  open, onToggle, label, closeLabel, children,
}: { open: boolean; onToggle: () => void; label: string; closeLabel: string; children: ReactNode }) {
  return (
    <div className="disclosure">
      <button type="button" className="btn btn--text btn--sm" onClick={onToggle} aria-expanded={open}>
        {open ? closeLabel : label}
      </button>
      {open ? <div className="disclosure__body">{children}</div> : null}
    </div>
  );
}
