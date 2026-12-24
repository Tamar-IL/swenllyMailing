/** The form being written: what it says, what it asks, where people go, how it looks. The real page stands beside it. */
import { useEffect, useId, useState } from 'react';
import { Link } from 'react-router-dom';
import { Choice } from '../designer/BlockFields.tsx';
import { DesignFrame } from '../designer/DesignFrame.tsx';
import { Toggle } from '../designer/PreviewPane.tsx';
import { useBrand } from '../designer/useBrand.ts';
import { CreateFieldDialog } from '../people/FieldDialogs.tsx';
import { usableGroups } from '../automation.tsx';
import { IconDown, IconRemove, IconUp } from '../designer/icons.tsx';
import { Button, TextArea, TextField } from '../primitives.tsx';
import { InfoStrip } from '../status.tsx';
import { PictureSlot } from '../pictures/PictureField.tsx';
import { Part, Tick } from './parts.tsx';
import { PlaceFields, RuleFields } from './PlaceFields.tsx';
import type { useDraft } from './useDraft.ts';
import { designer as designerWords_ } from '../../i18n/index.ts';
const { PALETTE, theme } = designerWords_;
import type { GroupView, PaletteId } from '../../lib/api.ts';
import { appears, fieldKeyOf, FORM_LAYOUTS, LIMITS, type FormContent, type FormField } from '../../lib/forms.ts';
import type { FieldList } from '../../lib/people.ts';
import { useQuery } from '../../lib/hooks.tsx';
import { forms as t } from '../../i18n/index.ts';

const e = t.editor;
const WIDTHS = { computer: 720, phone: 390 } as const;
/** A form that opens over a site is shown on a whole screen, so its place on it is the real one. */
const SCREENS = { computer: { width: 1180, height: 780 }, phone: { width: 390, height: 780 } } as const;
type View = 'site' | 'page' | 'thanks';
type Draft = ReturnType<typeof useDraft>;

/** Tall enough for the whole page; the box around it scrolls. */
export function formHeight(c: FormContent, width: number): number {
  const lines = (s: string) => s.split('\n').reduce((n, l) => n + Math.max(1, Math.ceil(l.length / (width < 500 ? 34 : 52))), 0);
  return Math.round((420 + lines(c.title) * 40 + lines(c.intro) * 26 + lines(c.consent) * 22 + c.fields.length * 82 + (c.choice ? 50 + c.choice.options.length * 44 : 0)) * (c.look.big ? 1.25 : 1) + (c.look.layout === 'band' ? 40 : 0) + (c.look.logo ? 90 : 0) + (width < 500 && c.look.layout === 'split' ? 160 : 0));
}

export function FormEditor({ formId, draft, pane }: { formId: string; draft: Draft; pane: 'edit' | 'preview' }) {
  const { content: c, change } = draft;
  const groups = useQuery<{ groups: GroupView[] }>('/api/groups');
  const fields = useQuery<FieldList>('/api/subscriber-fields');
  const [creating, setCreating] = useState(false);
  const kind = c.place.kind;
  const [view, setView] = useState<View>(kind === 'page' ? 'page' : 'site');
  useEffect(() => { setView(kind === 'page' ? 'page' : 'site'); }, [kind]);
  const [width, setWidth] = useState<keyof typeof WIDTHS>(() => (typeof window !== 'undefined' && window.innerWidth > 0 && window.innerWidth < 640 ? 'phone' : 'computer'));
  const missing = new Set(draft.missing);
  /** Said only for what the server also misses, and only once it has seen the latest words. */
  const need = (part: string, empty: boolean): string | null => (empty && missing.has(part) ? e.missing[part] ?? null : null);
  const set = <K extends keyof FormContent>(key: K, value: FormContent[K]) => change({ ...c, [key]: value });

  const src = `/api/forms/${formId}/preview?view=${view}&v=${draft.rev}`;

  return (
    <div className="studio form-studio" data-pane={pane}>
      <div className="studio__edit">
        <PlaceFields c={c} change={change} />
        <Part title={e.text.legend}>
          <TextField label={e.text.title} value={c.title} maxLength={LIMITS.title} error={need('title', c.title.trim() === '')} onChange={(ev) => set('title', ev.currentTarget.value)} />
          <TextArea label={e.text.intro} help={e.text.introHelp} rows={3} value={c.intro} maxLength={LIMITS.intro} onChange={(ev) => set('intro', ev.currentTarget.value)} />
          <TextField label={e.text.button} value={c.button} maxLength={LIMITS.button} error={need('button', c.button.trim() === '')} onChange={(ev) => set('button', ev.currentTarget.value)} />
        </Part>
        <Questions c={c} change={change} fields={fields.data} need={need} onNew={() => setCreating(true)} />
        <Groups c={c} change={change} groups={groups.data ? usableGroups(groups.data.groups).filter((g) => !g.rule) : null} need={need} />
        <Part title={e.consent.legend}>
          <TextArea label={e.consent.text} help={e.consent.help} rows={3} value={c.consent} maxLength={LIMITS.consent} error={need('consent', true)} onChange={(ev) => set('consent', ev.currentTarget.value)} />
          <Tick checked={c.consentTick} onChange={(on) => set('consentTick', on)} help={e.consent.tickHelp}>{e.consent.tick}</Tick>
          <InfoStrip>{e.consent.always}</InfoStrip>
        </Part>
        <Part title={e.after.legend}>
          <TextField label={e.after.title} value={c.thanksTitle} maxLength={LIMITS.thanksTitle} error={need('thanksTitle', c.thanksTitle.trim() === '')} onFocus={() => setView('thanks')} onChange={(ev) => set('thanksTitle', ev.currentTarget.value)} />
          <TextArea label={e.after.text} help={e.after.help} rows={3} value={c.thanksText} maxLength={LIMITS.thanksText} onFocus={() => setView('thanks')} onChange={(ev) => set('thanksText', ev.currentTarget.value)} />
        </Part>
        <RuleFields c={c} change={change} need={need} />
        <Look c={c} change={change} />
      </div>
      <div className="studio__preview">
        <section className="preview-pane" aria-label={e.preview.title}>
          <div className="preview-pane__bar">
            <Toggle label={e.preview.views} value={view} onChange={setView} options={[...(kind === 'page' ? [['page', e.preview.form] as const] : [['site', e.preview.site] as const, ['page', e.preview.page] as const]), ['thanks', e.preview.thanks]]} />
            <Toggle label={e.preview.widths} value={width} onChange={setWidth} options={[['computer', e.preview.computer], ['phone', e.preview.phone]]} />
          </div>
          <div className={`preview-pane__screen preview-pane__screen--${width}`}>
            {view === 'site' && appears(kind)
              ? <DesignFrame screen src={src} width={SCREENS[width].width} height={SCREENS[width].height} title={e.preview.frame} />
              : <DesignFrame src={src} width={WIDTHS[width]} height={formHeight(c, WIDTHS[width]) + (view === 'site' ? 420 : 0)} title={e.preview.frame} />}
          </div>
          {view === 'site' ? <p className="footnote">{e.preview.siteNote}</p> : null}
        </section>
      </div>
      <CreateFieldDialog
        open={creating} onClose={() => setCreating(false)}
        onCreated={(f) => { setCreating(false); fields.refetch(); change({ ...c, fields: [...c.fields, { kind: 'field', fieldId: f.id, label: f.name, required: false }] }); }}
      />
    </div>
  );
}

type PartProps = { c: FormContent; change: (next: FormContent) => void; need: (part: string, empty: boolean) => string | null };

function Questions({ c, change, fields, need, onNew }: PartProps & { fields: FieldList | null; onNew: () => void }) {
  const known = new Map((fields?.fields ?? []).map((f) => [f.id, f.name]));
  const nameOf = (f: FormField): string => (f.kind === 'name' ? e.ask.name : fields === null ? f.label : known.get(f.fieldId) ?? e.ask.gone);
  const set = (next: FormField[]) => change({ ...c, fields: next });
  const move = (i: number, by: number) => { const next = [...c.fields]; const [x] = next.splice(i, 1); next.splice(i + by, 0, x!); set(next); };
  const full = c.fields.length >= LIMITS.fields;
  const free = (fields?.fields ?? []).filter((f) => !c.fields.some((x) => x.kind === 'field' && x.fieldId === f.id));
  const hasName = c.fields.some((f) => f.kind === 'name');
  return (
    <Part title={e.ask.legend}>
      <p className="footnote">{e.ask.emailNote}</p>
      <ul className="form-questions">
        <li className="form-question form-question--fixed"><strong>{e.ask.email}</strong><span className="muted">{e.ask.always}</span></li>
        {c.fields.map((f, i) => {
          const what = nameOf(f);
          return (
            <li key={fieldKeyOf(f)} className="form-question">
              <div className="form-question__head">
                <strong dir="auto">{what}</strong>
                <span className="form-question__actions">
                  <button type="button" className="icon-btn" aria-label={e.ask.up(what)} title={e.ask.up(what)} disabled={i === 0} onClick={() => move(i, -1)}><IconUp /></button>
                  <button type="button" className="icon-btn" aria-label={e.ask.down(what)} title={e.ask.down(what)} disabled={i === c.fields.length - 1} onClick={() => move(i, 1)}><IconDown /></button>
                  <button type="button" className="icon-btn icon-btn--danger" aria-label={e.ask.remove(what)} title={e.ask.remove(what)} onClick={() => set(c.fields.filter((x) => x !== f))}><IconRemove /></button>
                </span>
              </div>
              <TextField label={e.ask.label(what)} value={f.label} maxLength={LIMITS.label} error={need('fields', f.label.trim() === '')} onChange={(ev) => { const label = ev.currentTarget.value; set(c.fields.map((x) => (x === f ? { ...x, label } : x))); }} />
              <label className="check-line"><input type="checkbox" checked={f.required} aria-label={e.ask.requiredOf(what)} onChange={(ev) => { const required = ev.currentTarget.checked; set(c.fields.map((x) => (x === f ? { ...x, required } : x))); }} /><span>{e.ask.required}</span></label>
            </li>
          );
        })}
      </ul>
      {full ? <p className="footnote">{e.ask.full(LIMITS.fields)}</p> : (
        <div className="form-add" role="group" aria-label={e.ask.add}>
          <span className="form-add__label">{e.ask.add}</span>
          {hasName ? null : <Button size="sm" onClick={() => set([{ kind: 'name', label: e.ask.addName, required: false }, ...c.fields])}>{e.ask.addName}</Button>}
          {free.map((f) => <Button key={f.id} size="sm" onClick={() => set([...c.fields, { kind: 'field', fieldId: f.id, label: f.name.slice(0, LIMITS.label), required: false }])}>{f.name}</Button>)}
          <Button size="sm" variant="quiet" onClick={onNew}>{e.ask.addField}</Button>
        </div>
      )}
    </Part>
  );
}

function Groups({ c, change, groups, need }: PartProps & { groups: GroupView[] | null }) {
  const joined = new Set(c.groupIds);
  const gone = groups === null ? [] : c.groupIds.filter((id) => !groups.some((g) => g.id === id));
  const options = c.choice?.options ?? [];
  const optionGone = groups === null ? [] : options.filter((o) => !groups.some((g) => g.id === o.groupId));
  const setChoice = (choice: FormContent['choice']) => change({ ...c, choice });
  const drop = (id: string) => <Button size="sm" variant="quiet" onClick={() => change({ ...c, groupIds: c.groupIds.filter((x) => x !== id), choice: c.choice ? { ...c.choice, options: c.choice.options.filter((o) => o.groupId !== id) } : null })}>{e.groups.remove}</Button>;
  return (
    <Part title={e.groups.legend}>
      <p className="footnote">{e.groups.lead}</p>
      {groups?.length === 0 ? <p>{e.groups.none} <Link to="/subscribers/groups">{e.groups.make}</Link></p> : null}
      {groups && groups.length > 0 ? (
        <div className="form-groups">
          {groups.map((g) => (
            <Tick key={g.id} checked={joined.has(g.id)} onChange={(on) => change({
              ...c, groupIds: on ? [...c.groupIds, g.id] : c.groupIds.filter((x) => x !== g.id),
              // Whoever joins it anyway has nothing to choose.
              choice: on && c.choice ? { ...c.choice, options: c.choice.options.filter((o) => o.groupId !== g.id) } : c.choice,
            })}><bdi>{g.name}</bdi></Tick>
          ))}
        </div>
      ) : null}
      {gone.map((id) => <p key={id} className="form-gone">{e.groups.gone} {drop(id)}</p>)}
      {groups && groups.length > 0 ? (
        <Tick checked={c.choice !== null} help={e.groups.choiceHelp} onChange={(on) => setChoice(on ? { label: e.groups.choiceDefault, options: [] } : null)}>{e.groups.choice}</Tick>
      ) : null}
      {c.choice ? (
        <div className="form-choice">
          <TextField label={e.groups.choiceLabel} value={c.choice.label} maxLength={LIMITS.label} error={need('choice', c.choice.label.trim() === '')} onChange={(ev) => setChoice({ label: ev.currentTarget.value, options })} />
          {(groups ?? []).filter((g) => !joined.has(g.id)).map((g) => {
            const o = options.find((x) => x.groupId === g.id);
            return (
              <div key={g.id} className="form-choice__option">
                <Tick checked={o !== undefined} onChange={(on) => setChoice({ label: c.choice!.label, options: on ? (options.length >= LIMITS.options ? options : [...options, { groupId: g.id, label: g.name.slice(0, LIMITS.label) }]) : options.filter((x) => x.groupId !== g.id) })}><bdi>{g.name}</bdi></Tick>
                {o ? <TextField label={e.groups.optionLabel(g.name)} value={o.label} maxLength={LIMITS.label} error={need('choice', o.label.trim() === '')} onChange={(ev) => { const label = ev.currentTarget.value; setChoice({ label: c.choice!.label, options: options.map((x) => (x === o ? { ...x, label } : x)) }); }} /> : null}
              </div>
            );
          })}
          {options.length === 0 && need('choice', true) !== null ? <p className="form-gone" role="status">{e.missing.choiceNone}</p> : null}
          {optionGone.map((o) => <p key={o.groupId} className="form-gone">{e.groups.gone} {drop(o.groupId)}</p>)}
        </div>
      ) : null}
    </Part>
  );
}

function Look({ c, change }: { c: FormContent; change: (next: FormContent) => void }) {
  const name = useId();
  const { answer } = useBrand();
  const look = c.look;
  const set = (next: Partial<FormContent['look']>) => change({ ...c, look: { ...look, ...next } });
  return (
    <Part title={e.look.legend}>
      <Choice legend={e.look.layout} value={look.layout} options={FORM_LAYOUTS.map((l) => [l, e.look.layouts[l]] as const)} onChange={(layout) => set({ layout })} />
      {look.layout === 'split' ? (
        <div className="form-picture">
          <PictureSlot
            picture={look.picture === null ? null : { pictureId: look.picture, sha256: '', width: 0, height: 0, bytes: 0, kind: 'jpeg' }} alt="" label={e.look.picture} optional
            onPick={(pic) => set({ picture: pic.id })} onRemove={() => set({ picture: null })}
          />
          <p className="footnote">{e.look.pictureHelp}</p>
        </div>
      ) : null}
      <Choice legend={e.look.corners} value={look.corners} options={[['soft', e.look.cornerNames.soft], ['square', e.look.cornerNames.square], ['round', e.look.cornerNames.round]]} onChange={(corners) => set({ corners })} />
      <Choice legend={e.look.align} value={look.align} options={[['start', e.look.aligns.start], ['center', e.look.aligns.center]]} onChange={(align) => set({ align })} />
      <Choice legend={e.look.source} value={look.brand ? 'brand' : 'own'} options={[['brand', e.look.brand], ['own', e.look.own]]} onChange={(v) => set({ brand: v === 'brand' })} />
      {look.brand ? <p className="footnote">{e.look.brandHelp} <Link to="/settings#brand">{e.look.brandLink}</Link></p> : (
        <>
          <fieldset className="swatches">
            <legend className="visually-hidden">{e.look.source}</legend>
            {(Object.keys(PALETTE) as PaletteId[]).map((id) => (
              <label key={id} className="swatch">
                <input type="radio" name={name} checked={look.accent === null && look.palette === id} onChange={() => set({ palette: id, accent: null })} />
                <span className="swatch__dot" style={{ background: PALETTE[id].color }} aria-hidden />
                <span className="swatch__name">{PALETTE[id].name}</span>
              </label>
            ))}
          </fieldset>
          <div className="custom-colour">
            <label className="custom-colour__pick"><input type="color" value={look.accent ?? PALETTE[look.palette].color} onChange={(ev) => set({ accent: ev.currentTarget.value.toLowerCase() })} /><span>{theme.custom}</span></label>
          </div>
          <Choice legend={theme.font} value={look.font} options={[['modern', theme.modern], ['classic', theme.classic]]} onChange={(font) => set({ font })} />
        </>
      )}
      {answer && answer.brand.logo === null
        ? <p className="footnote">{e.look.noLogo} <Link to="/settings#brand">{e.look.brandLink}</Link></p>
        : <Tick checked={look.logo} onChange={(logo) => set({ logo })}>{e.look.logo}</Tick>}
      <Tick checked={look.big} onChange={(big) => set({ big })} help={e.look.bigHelp}>{e.look.big}</Tick>
    </Part>
  );
}
