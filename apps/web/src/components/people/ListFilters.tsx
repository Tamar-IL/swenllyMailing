/**
 * apps/web/src/components/people/ListFilters.tsx — search, order, the filter panel, the chips that say what is on, and
 * the column chooser. The URL is the only state: every control here just asks for the next one.
 */
import { useEffect, useState } from 'react';
import { Button, Checkbox, Modal, TextField } from '../primitives.tsx';
import { SelectField, usableGroups } from '../automation.tsx';
import { IconSearch } from '../icons.tsx';
import { FieldConditionEditor, describeFilter, isComplete } from './FieldCondition.tsx';
import type { GroupView } from '../../lib/api.ts';
import { COLUMNS, DEFAULT_COLUMNS, SORTS, filtersOn, type FieldFilter, type FieldView, type ListState, type Sort } from '../../lib/people.ts';
import { people as t } from '../../i18n/index.ts';

export function ListTools({ state, onChange, groups, fields, onColumns }: {
  state: ListState; onChange: (patch: Partial<ListState>) => void; groups: readonly GroupView[]; fields: readonly FieldView[]; onColumns: () => void;
}) {
  const [search, setSearch] = useState(state.q);
  const [open, setOpen] = useState(false);
  const [draft, setDraft] = useState<FieldFilter | null>(state.field);
  useEffect(() => setSearch(state.q), [state.q]);
  const applied = JSON.stringify(state.field);
  useEffect(() => setDraft(JSON.parse(applied) as FieldFilter | null), [applied]);
  const usable = usableGroups(groups);
  const pending = draft !== null && JSON.stringify(draft) !== applied;

  return (
    <div className="people-tools">
      <form className="search people-search" role="search" onSubmit={(e) => { e.preventDefault(); onChange({ q: search.trim() }); }}>
        <TextField label={t.list.searchLabel} placeholder={t.list.searchPlaceholder} value={search} type="search" maxLength={200} onChange={(e) => setSearch(e.currentTarget.value)} />
        <Button type="submit" variant="secondary" icon={<IconSearch size={18} />}>{t.list.search}</Button>
        <SelectField label={t.list.sortLabel} placeholder={null} value={state.sort} onChange={(v) => onChange({ sort: v as Sort })}
          options={SORTS.map((s) => ({ value: s, label: t.list.sorts[s]! }))} />
        <Button variant="quiet" aria-expanded={open} onClick={() => setOpen((v) => !v)}>
          {open ? t.list.filtersClose : filtersOn(state) > 0 ? `${t.list.filtersOpen} · ${filtersOn(state)}` : t.list.filtersOpen}
        </Button>
        <Button variant="quiet" onClick={onColumns}>{t.list.columns}</Button>
      </form>

      {open ? (
        <form className="people-filters" aria-label={t.list.filtersOpen} onSubmit={(e) => { e.preventDefault(); if (draft && isComplete(draft)) onChange({ field: draft }); }}>
          <SelectField label={t.list.groupFilter} placeholder={t.list.anyGroup} value={state.group} onChange={(group) => onChange({ group })}
            options={usable.map((g) => ({ value: g.id, label: g.name }))} />
          {fields.length > 0 ? (
            <>
              <FieldConditionEditor value={draft} fields={fields} placeholder={t.list.anyField}
                onChange={(next) => { setDraft(next); if (next === null) onChange({ field: null }); }} />
              {pending ? (
                <div className="people-filters__go">
                  {isComplete(draft!) ? <Button type="submit" variant="primary">{t.ops.apply}</Button>
                    : <Button variant="primary" disabled disabledReason={t.ops.incomplete}>{t.ops.apply}</Button>}
                </div>
              ) : null}
            </>
          ) : <p className="footnote">{t.ops.noFields}</p>}
        </form>
      ) : null}

      {filtersOn(state) > 0 ? (
        <ul className="filter-chips-on">
          {state.group ? <Chip label={`${t.list.groupFilter}: ${groups.find((g) => g.id === state.group)?.name ?? '…'}`} onRemove={() => onChange({ group: '' })} /> : null}
          {state.field ? <Chip label={describeFilter(state.field, fields)} onRemove={() => onChange({ field: null })} /> : null}
          {state.silent ? <Chip label={t.list.silentChip(state.silent)} onRemove={() => onChange({ silent: 0 })} /> : null}
          <li><Button variant="quiet" size="sm" onClick={() => onChange({ group: '', field: null, silent: 0 })}>{t.list.clearAll}</Button></li>
        </ul>
      ) : null}
    </div>
  );
}

const Chip = ({ label, onRemove }: { label: string; onRemove: () => void }) => (
  <li className="on-chip">
    <span dir="auto">{label}</span>
    <button type="button" className="on-chip__x" aria-label={t.list.remove(label)} onClick={onRemove}>
      <svg width="12" height="12" viewBox="0 0 12 12" aria-hidden focusable="false"><path d="M2 2l8 8M10 2l-8 8" stroke="currentColor" strokeWidth="1.6" fill="none" /></svg>
    </button>
  </li>
);

export function ColumnsDialog({ open, columns, fields, onChange, onClose }: {
  open: boolean; columns: readonly string[]; fields: readonly FieldView[]; onChange: (next: string[]) => void; onClose: () => void;
}) {
  const all = [...COLUMNS.map((k) => ({ key: k as string, label: t.list.column[k]! })), ...fields.map((f) => ({ key: `f:${f.id}`, label: f.name }))];
  const toggle = (key: string, on: boolean) => onChange(all.map((c) => c.key).filter((k) => (k === key ? on : columns.includes(k))));
  return (
    <Modal
      open={open} title={t.list.columnsTitle} onClose={onClose}
      footer={(
        <>
          <Button variant="quiet" onClick={() => onChange([...DEFAULT_COLUMNS])}>{t.list.columnsReset}</Button>
          <Button variant="primary" onClick={onClose}>{t.list.done}</Button>
        </>
      )}
    >
      <p className="footnote">{t.list.columnsHelp}</p>
      <ul className="column-list">
        {all.map((c) => <li key={c.key}><Checkbox label={<span dir="auto">{c.label}</span>} checked={columns.includes(c.key)} onChange={(on) => toggle(c.key, on)} /></li>)}
      </ul>
    </Modal>
  );
}
