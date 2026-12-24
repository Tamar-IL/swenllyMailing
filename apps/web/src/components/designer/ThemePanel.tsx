/** The look of the whole message: eight palettes or a colour of one's own, the typeface, the top line. */
import { TextField } from '../primitives.tsx';
import { Choice } from './BlockFields.tsx';
import { IconChevron } from './icons.tsx';
import * as he from '../../i18n/heDesigner.ts';
import type { EmailDesign, PaletteId } from '../../lib/api.ts';

export function ThemePanel({ design, onChange }: { design: EmailDesign; onChange: (next: EmailDesign, key?: string) => void }) {
  return (
    <details className="theme-panel">
      <summary>
        <span>{he.theme.title}</span>
        <span className="theme-panel__dot" style={{ background: design.accent ?? he.PALETTE[design.palette].color }} aria-hidden />
        <IconChevron />
      </summary>
      <div className="theme-panel__body">
        <fieldset className="swatches">
          <legend>{he.theme.palette}</legend>
          {(Object.keys(he.PALETTE) as PaletteId[]).map((id) => (
            <label key={id} className="swatch">
              <input
                type="radio" name="palette" checked={design.accent === null && design.palette === id}
                onChange={() => onChange({ ...design, palette: id, accent: null })}
              />
              <span className="swatch__dot" style={{ background: he.PALETTE[id].color }} aria-hidden />
              <span className="swatch__name">{he.PALETTE[id].name}</span>
            </label>
          ))}
        </fieldset>
        <div className="custom-colour">
          <label className="custom-colour__pick">
            <input
              type="color" value={design.accent ?? he.PALETTE[design.palette].color}
              onChange={(e) => onChange({ ...design, accent: e.currentTarget.value.toLowerCase() }, 'accent')}
            />
            <span>{he.theme.custom}</span>
          </label>
          {design.accent ? <button type="button" className="btn btn--text btn--sm" onClick={() => onChange({ ...design, accent: null })}>{he.theme.customClear}</button> : null}
          <p className="footnote">{he.theme.customHelp}</p>
        </div>
        <Choice legend={he.theme.font} value={design.font} options={[['modern', he.theme.modern], ['classic', he.theme.classic]]} onChange={(font) => onChange({ ...design, font })} />
        <label className="check-line">
          <input type="checkbox" checked={design.masthead} onChange={(e) => onChange({ ...design, masthead: e.currentTarget.checked })} />
          <span>{he.theme.masthead}</span>
        </label>
        <TextField
          label={he.theme.preheader} help={he.theme.preheaderHelp} value={design.preheader} maxLength={150}
          onChange={(e) => onChange({ ...design, preheader: e.currentTarget.value }, 'preheader')}
        />
      </div>
    </details>
  );
}
