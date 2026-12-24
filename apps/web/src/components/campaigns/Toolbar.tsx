/**
 * apps/web/src/components/campaigns/Toolbar.tsx — search, order and filters. All of it lives in the address; the search box
 * waits for a pause in the typing before it writes there.
 */
import { useEffect, useId, useRef, useState } from 'react';
import { Button } from '../primitives.tsx';
import { IconSearch, IconX } from '../icons.tsx';
import { campaigns as hc } from '../../i18n/index.ts';
import type { GroupView } from '../../lib/api.ts';
import { activeFilters, defaultSort, type CampaignFolder, type CampaignSort, type CampaignTab, type CampaignView } from '../../lib/campaigns.ts';

export function Toolbar({ view, tab, groups, folders, onChange, onManageFolders }: {
  view: CampaignView; tab: CampaignTab; groups: GroupView[]; folders: CampaignFolder[];
  /** `null`: this person cannot change folders. */
  onManageFolders: (() => void) | null;
  onChange: (next: Partial<CampaignView>) => void;
}) {
  const id = useId();
  const [text, setText] = useState(view.q);
  const [open, setOpen] = useState(activeFilters(view) > 0);
  const box = useRef<HTMLInputElement>(null);
  const change = useRef(onChange);
  useEffect(() => { change.current = onChange; });
  // Back, or a cleared filter: the box follows the address. What the box itself wrote there changes nothing here.
  const written = useRef(view.q);
  useEffect(() => { if (view.q !== written.current) { written.current = view.q; setText(view.q); } }, [view.q]);
  useEffect(() => {
    if (text === written.current) return;
    const timer = setTimeout(() => { written.current = text; change.current({ q: text }); }, 300);
    return () => clearTimeout(timer);
  }, [text]);

  const active = activeFilters(view);
  const sorts = tab === 'outbox' ? hc.toolbar.outboxSorts : hc.toolbar.sorts;
  const pick = (key: 'audience' | 'folder', label: string, options: [string, string][]) => (
    <div className="field">
      <label className="field__label" htmlFor={`${id}-${key}`}>{label}</label>
      <select id={`${id}-${key}`} className="input select" value={view[key]} onChange={(e) => onChange({ [key]: e.currentTarget.value })}>
        {options.map(([value, name]) => <option key={value} value={value}>{name}</option>)}
        {/* A group or folder that is gone but still in the address: the choice stays visible, so it can be undone. */}
        {options.some(([value]) => value === view[key]) ? null : <option value={view[key]}>{key === 'folder' ? hc.toolbar.goneFolder : hc.toolbar.goneGroup}</option>}
      </select>
    </div>
  );
  const day = (key: 'from' | 'to', label: string) => (
    <div className="field">
      <label className="field__label" htmlFor={`${id}-${key}`}>{label}</label>
      <input id={`${id}-${key}`} type="date" className="input" value={view[key]} {...(key === 'to' && view.from ? { min: view.from } : {})}
        onChange={(e) => onChange({ [key]: e.currentTarget.value })} />
    </div>
  );

  return (
    <div className="campaign-tools">
      <div className="campaign-tools__row">
        <div className="campaign-search" role="search">
          <IconSearch size={18} />
          <input ref={box} type="search" dir="auto" className="input" aria-label={hc.toolbar.search} placeholder={hc.toolbar.search} maxLength={200}
            value={text} onChange={(e) => setText(e.currentTarget.value)} />
          {text !== '' ? (
            <button type="button" className="campaign-search__clear" aria-label={hc.toolbar.clearSearch}
              onClick={() => { written.current = ''; setText(''); onChange({ q: '' }); box.current?.focus(); }}><IconX size={16} /></button>
          ) : null}
        </div>
        <label className="campaign-sort">
          <span>{hc.toolbar.sort}</span>
          <select className="input select" value={view.sort ?? defaultSort(tab)} onChange={(e) => onChange({ sort: e.currentTarget.value as CampaignSort })}>
            {(['newest', 'oldest', 'name'] as const).map((s) => <option key={s} value={s}>{sorts[s]}</option>)}
          </select>
        </label>
        <Button variant="secondary" aria-expanded={open} aria-controls={`${id}-filters`} onClick={() => setOpen((o) => !o)}>{hc.toolbar.filters(active)}</Button>
      </div>
      {open ? (
        <div id={`${id}-filters`} className="campaign-tools__filters">
          {pick('audience', hc.toolbar.audience, [['', hc.toolbar.anyAudience], ['all', hc.toolbar.everyone],
            ...(tab === 'drafts' || view.audience === 'unchosen' ? [['unchosen', hc.toolbar.unchosen] as [string, string]] : []),
            ...groups.map((g): [string, string] => [g.id, g.archivedAt === null ? g.name : hc.toolbar.archivedGroup(g.name)])])}
          {pick('folder', hc.toolbar.folder, [['', hc.toolbar.anyFolder], ['none', hc.toolbar.noFolder], ...folders.map((f): [string, string] => [f.id, hc.toolbar.folderOption(f.name, f.campaigns)])])}
          {day('from', hc.toolbar.from)}
          {day('to', hc.toolbar.to)}
          <div className="campaign-tools__links">
            {active > 0 ? <Button variant="text" size="sm" onClick={() => onChange({ audience: '', folder: '', from: '', to: '' })}>{hc.toolbar.clear}</Button> : null}
            {onManageFolders ? <Button variant="text" size="sm" onClick={onManageFolders}>{hc.toolbar.manageFolders}</Button> : null}
          </div>
        </div>
      ) : null}
    </div>
  );
}
