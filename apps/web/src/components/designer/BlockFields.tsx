/** The form of one block, by its type. Every change hands the whole block back. */
import { useState } from 'react';
import { Checkbox, TextField } from '../primitives.tsx';
import { RichTextField } from './RichTextField.tsx';
import { RowsFields } from './RowsFields.tsx';
import { PictureField } from '../pictures/PictureField.tsx';
import { pictures as hp } from '../../i18n/index.ts';
import { designer as he } from '../../i18n/index.ts';
import type { DesignBlock, GroupView, PictureRef } from '../../lib/api.ts';
import { blockIssues, hasRows, LIMITS, punycodeHost } from '../../lib/design.ts';

/** A refusal the server gave for this block; `field` is the part after `blocks.N.`. */
export type BlockError = { field: string; message: string };

export function Choice<V extends string | number>({
  legend, value, options, onChange,
}: { legend: string; value: V; options: readonly (readonly [V, string])[]; onChange: (v: V) => void }) {
  const name = `${legend}-${useState(() => Math.random().toString(36).slice(2))[0]}`;
  return (
    <fieldset className="segmented">
      <legend>{legend}</legend>
      {options.map(([v, label]) => (
        <label key={v} className="segmented__opt">
          <input type="radio" name={name} checked={value === v} onChange={() => onChange(v)} />
          <span>{label}</span>
        </label>
      ))}
    </fieldset>
  );
}

const ALIGN = [['start', he.fields.alignStart], ['center', he.fields.alignCenter]] as const;

type FieldsProps = { block: DesignBlock; onChange: (next: DesignBlock) => void; error: BlockError | null };

/** An ordinary choice is left out of the block, not written as a word of its own: that is how it is stored. */
const without = (b: DesignBlock, key: 'look' | 'shape' | 'band', value: string | null): DesignBlock => {
  const { [key]: _was, ...rest } = b as DesignBlock & Record<typeof key, unknown>;
  return (value === null ? rest : { ...rest, [key]: value }) as DesignBlock;
};

export function BlockFields(props: FieldsProps) {
  const { block, onChange } = props;
  // A banner has a ground of its own, except the one that is only a big title: nothing would show behind the others.
  const canStandOnTint = block.type !== 'hero' || block.look === 'side';
  return (
    <>
      {hasRows(block) ? <RowsFields block={block} onChange={onChange} error={props.error} /> : <OwnFields {...props} />}
      {canStandOnTint ? (
        <div>
          <Checkbox label={he.fields.band} checked={block.band === 'tint'} onChange={(on) => onChange(without(block, 'band', on ? 'tint' : null))} />
          <p className="footnote">{he.fields.bandHelp}</p>
        </div>
      ) : null}
    </>
  );
}

function OwnFields({ block, onChange, error }: FieldsProps) {
  const [touched, setTouched] = useState<Record<string, boolean>>({});
  const issues = blockIssues(block);
  /** The message under one field: the server's, or ours once the owner has left the field empty. */
  const err = (field: string): string | null => {
    if (error && (error.field === field || error.field.startsWith(`${field}.`))) return error.message;
    const issue = issues.find((i) => i.field === field);
    if (!issue) return null;
    // A link typed on a button is told at once; a half-typed address only after leaving the field.
    if (field === 'label' && issue.problem === 'invalid') return he.issues.labelLink;
    if (issue.problem === 'invalid') return touched[field] ? he.issues.url : null;
    return touched[field] ? he.issues.required : null;
  };
  const leave = (field: string) => () => setTouched((t) => ({ ...t, [field]: true }));
  const set = (patch: Record<string, unknown>) => onChange({ ...block, ...patch } as DesignBlock);

  const input = (field: string, label: string, value: string, max: number, extra: { help?: string; dir?: 'ltr' } = {}) => (
    <TextField
      label={label} value={value} maxLength={max} error={err(field)} onBlur={leave(field)}
      {...(extra.help ? { help: extra.help } : {})} {...(extra.dir ? { dir: extra.dir, inputMode: 'url' as const } : {})}
      onChange={(e) => set({ [field]: e.currentTarget.value })}
    />
  );
  const rich = (field: string, label: string, value: string, max: number, rows = 4) => (
    <RichTextField label={label} value={value} maxLength={max} rows={rows} error={err(field)} onBlur={leave(field)} onChange={(v) => set({ [field]: v })} />
  );

  /** `picture` is left out, not set to null: that is how a design without one is stored. */
  const picture = (value: PictureRef | undefined, optional: boolean) => (
    <PictureField
      picture={value ?? null} optional={optional} error={error?.field === 'picture' ? error.message : null}
      altError={err('picture.alt') ? hp.field.altRequired : null} onAltBlur={leave('picture.alt')}
      onChange={(next) => { const { picture: _was, ...rest } = block as DesignBlock & { picture?: PictureRef }; onChange((next ? { ...rest, picture: next } : rest) as DesignBlock); }}
    />
  );
  const link = (value: string) => input('url', hp.field.url, value, LIMITS.url, { dir: 'ltr', help: punycodeHost(value) ? `${he.fields.urlPunycode} ${punycodeHost(value)}` : hp.field.urlHelp });

  switch (block.type) {
    case 'picture': return (
      <>
        {picture(block.picture, false)}
        <Choice legend={hp.field.size} value={block.size} options={[['full', hp.field.sizes.full], ['medium', hp.field.sizes.medium], ['small', hp.field.sizes.small]]} onChange={(size) => set({ size })} />
        {input('caption', hp.field.caption, block.caption, 300)}
        {link(block.url)}
      </>
    );
    case 'pictureText': return (
      <>
        {picture(block.picture, false)}
        {input('title', hp.field.sideTitle, block.title, LIMITS.short)}
        {rich('text', he.fields.text, block.text, 2000)}
        <div>
          <Choice legend={hp.field.side} value={block.side} options={[['start', hp.field.sideStart], ['end', hp.field.sideEnd]]} onChange={(side) => set({ side })} />
          <p className="footnote">{hp.field.sideHelp}</p>
        </div>
        {link(block.url)}
      </>
    );
    case 'hero': return (
      <>
        {input('title', he.fields.title, block.title, LIMITS.short)}
        {input('kicker', he.fields.kicker, block.kicker, LIMITS.label)}
        {rich('subtitle', he.fields.subtitle, block.subtitle, 400, 2)}
        {picture(block.picture, true)}
        <Choice
          legend={hp.field.look} value={block.look ?? 'accent'}
          options={[['accent', hp.field.lookAccent], ['dark', hp.field.lookDark], ['light', hp.field.lookLight], ['frame', hp.field.lookFrame], ['side', hp.field.lookSide]]}
          onChange={(look) => { const next = without(block, 'look', look === 'accent' ? null : look); onChange(look === 'side' ? next : without(next, 'band', null)); }}
        />
      </>
    );
    case 'heading': return (
      <>
        {input('text', he.fields.headingText, block.text, LIMITS.short)}
        <div className="choice-row">
          <Choice legend={he.fields.level} value={block.level} options={[[1, he.fields.levelBig], [2, he.fields.levelSmall]]} onChange={(level) => set({ level })} />
          <Choice legend={he.fields.align} value={block.align} options={ALIGN} onChange={(align) => set({ align })} />
        </div>
        <Checkbox label={he.fields.rule} checked={block.look === 'rule'} onChange={(on) => onChange(without(block, 'look', on ? 'rule' : null))} />
      </>
    );
    case 'text': return (
      <>
        {rich('text', he.fields.text, block.text, LIMITS.text, 6)}
        <div className="choice-row">
          <Choice legend={he.fields.size} value={block.size} options={[['small', he.fields.small], ['normal', he.fields.normal], ['large', he.fields.large]]} onChange={(size) => set({ size })} />
          <Choice legend={he.fields.align} value={block.align} options={ALIGN} onChange={(align) => set({ align })} />
        </div>
      </>
    );
    case 'list': return (
      <>
        <RichTextField
          label={he.fields.items} help={he.fields.itemsHelp} value={block.items.join('\n')} rows={5} error={err('items')} onBlur={leave('items')}
          onChange={(v) => set({ items: v.split('\n').slice(0, LIMITS.items).map((i) => i.slice(0, 500)) })}
        />
        <Choice legend={he.fields.listStyle} value={block.style} options={[['bullet', he.fields.bullet], ['check', he.fields.check], ['number', he.fields.number]]} onChange={(style) => set({ style })} />
      </>
    );
    case 'button': return (
      <>
        {input('label', he.fields.buttonLabel, block.label, LIMITS.label)}
        <Choice legend={he.fields.action} value={block.action} options={[['reply', he.fields.actionReply], ['link', he.fields.actionLink]]} onChange={(action) => set({ action })} />
        {block.action === 'link'
          ? input('url', he.fields.url, block.url, LIMITS.url, {
              dir: 'ltr', help: punycodeHost(block.url) ? `${he.fields.urlPunycode} ${punycodeHost(block.url)}` : he.fields.actionLinkNote,
            })
          : input('replySubject', he.fields.replySubject, block.replySubject, 120, { help: he.fields.replySubjectHelp })}
        <Choice legend={he.fields.buttonStyle} value={block.style} options={[['solid', he.fields.solid], ['outline', he.fields.outline]]} onChange={(style) => set({ style })} />
        <Choice legend={he.fields.shape} value={block.shape ?? 'rounded'} options={[['rounded', he.fields.shapeRounded], ['pill', he.fields.shapePill], ['wide', he.fields.shapeWide]]} onChange={(shape) => onChange(without(block, 'shape', shape === 'rounded' ? null : shape))} />
      </>
    );
    case 'callout': return (
      <>
        {input('title', he.fields.calloutTitle, block.title, LIMITS.short)}
        {rich('text', he.fields.text, block.text, 2000)}
        <Choice legend={he.fields.tone} value={block.tone} options={[['accent', he.fields.toneAccent], ['success', he.fields.toneSuccess], ['warning', he.fields.toneWarning], ['neutral', he.fields.toneNeutral]]} onChange={(tone) => set({ tone })} />
      </>
    );
    case 'product': return (
      <>
        {input('title', he.fields.productTitle, block.title, LIMITS.short)}
        {rich('description', he.fields.description, block.description, 1000, 3)}
        <div className="field-row">
          {input('price', he.fields.price, block.price, 40)}
          {input('oldPrice', he.fields.oldPrice, block.oldPrice, 40)}
        </div>
        {input('note', he.fields.note, block.note, LIMITS.short)}
        {picture(block.picture, true)}
      </>
    );
    case 'coupon': return (
      <>
        {input('title', he.fields.couponTitle, block.title, LIMITS.short)}
        {input('code', he.fields.code, block.code, 40)}
        {input('note', he.fields.note, block.note, LIMITS.short)}
      </>
    );
    case 'event': return (
      <>
        {input('title', he.fields.eventTitle, block.title, LIMITS.short)}
        <div className="field-row">
          {input('date', he.fields.date, block.date, 80)}
          {input('time', he.fields.time, block.time, 80)}
        </div>
        {input('place', he.fields.place, block.place, LIMITS.short)}
        {rich('note', he.fields.note, block.note, 500, 2)}
      </>
    );
    case 'columns': {
      const column = (i: number, patch: Record<string, string>) => set({ columns: block.columns.map((c, j) => (j === i ? { ...c, ...patch } : c)) });
      return (
        <>
          <Choice
            legend={he.fields.columnCount} value={block.columns.length} options={[[2, '2'], [3, '3']]}
            onChange={(n) => set({ columns: n === 3 ? [...block.columns, { title: '', text: '' }] : block.columns.slice(0, 2) })}
          />
          {block.columns.map((c, i) => (
            <fieldset key={i} className="column-fields">
              <legend>{he.fields.column(i + 1)}</legend>
              <TextField label={he.fields.columnTitle} value={c.title} maxLength={120} onChange={(e) => column(i, { title: e.currentTarget.value })} />
              <RichTextField
                label={he.fields.columnText} value={c.text} maxLength={1000} rows={3} error={err(`columns.${i}.text`)}
                onBlur={leave(`columns.${i}.text`)} onChange={(v) => column(i, { text: v })}
              />
            </fieldset>
          ))}
        </>
      );
    }
    case 'quote': return (
      <>
        {rich('text', he.fields.quoteText, block.text, 1000, 3)}
        {input('author', he.fields.author, block.author, 120)}
      </>
    );
    case 'spacer': return (
      <Choice legend={he.fields.spacerSize} value={block.size} options={[['small', he.fields.small], ['medium', he.fields.medium], ['large', he.fields.large]]} onChange={(size) => set({ size })} />
    );
    case 'file': return (
      <>
        <p className="file-fact"><bdi>{block.name}</bdi>{block.sizeText ? <span className="muted"> · {he.fields.fileSize} <bdi>{block.sizeText}</bdi></span> : null}</p>
        <p className="footnote">{he.fields.fileNote}</p>
        {err('fileId') ? <p className="field__error" role="alert">{err('fileId')}</p> : null}
      </>
    );
    case 'divider': return (
      <Choice legend={he.fields.buttonStyle} value={block.look ?? 'plain'} options={[['plain', he.fields.dividerPlain], ['short', he.fields.dividerShort], ['dots', he.fields.dividerDots]]} onChange={(look) => onChange(without(block, 'look', look === 'plain' ? null : look))} />
    );
    default: return null;
  }
}

/** "Who sees this block": everyone, members of a group, or everyone else. */
export function AudienceSelect({ block, groups, onChange }: { block: DesignBlock; groups: GroupView[]; onChange: (next: DesignBlock) => void }) {
  if (groups.length === 0 && !block.showTo) return null;
  const value = block.showTo ? `${block.showTo.mode}:${block.showTo.groupId}` : '';
  const known = !block.showTo || groups.some((g) => g.id === block.showTo!.groupId);
  return (
    <label className="field">
      <span className="field__label">{he.fields.audience}</span>
      <select
        className="input" value={value}
        onChange={(e) => {
          const [m, groupId] = e.currentTarget.value.split(':');
          onChange({ ...block, showTo: groupId ? { mode: m === 'not_in' ? 'not_in' : 'in', groupId } : null });
        }}
      >
        <option value="">{he.fields.audienceAll}</option>
        {!known ? <option value={value}>{he.fields.audienceGone}</option> : null}
        <optgroup label={he.fields.audienceIn}>
          {groups.map((g) => <option key={g.id} value={`in:${g.id}`}>{`${he.fields.audienceIn} ${g.name}`}</option>)}
        </optgroup>
        <optgroup label={he.fields.audienceNot}>
          {groups.map((g) => <option key={g.id} value={`not_in:${g.id}`}>{`${he.fields.audienceNot} ${g.name}`}</option>)}
        </optgroup>
      </select>
    </label>
  );
}
