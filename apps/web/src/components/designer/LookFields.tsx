/** Colours, typeface, the top line and the logo: the same form for one message and for the brand. */
import { useId } from 'react';
import { PictureSlot } from '../pictures/PictureField.tsx';
import { Choice } from './BlockFields.tsx';
import { designer as he } from '../../i18n/index.ts';
import { pictures as hp } from '../../i18n/index.ts';
import type { Brand, PaletteId } from '../../lib/api.ts';
import { toFacts } from '../../lib/pictures.ts';

export function LookFields({ look, onChange, businessName = '' }: { look: Brand; onChange: (next: Brand, key?: string) => void; businessName?: string }) {
  const name = useId();
  return (
    <>
      <fieldset className="swatches">
        <legend>{he.theme.palette}</legend>
        {(Object.keys(he.PALETTE) as PaletteId[]).map((id) => (
          <label key={id} className="swatch">
            <input type="radio" name={name} checked={look.accent === null && look.palette === id} onChange={() => onChange({ ...look, palette: id, accent: null })} />
            <span className="swatch__dot" style={{ background: he.PALETTE[id].color }} aria-hidden />
            <span className="swatch__name">{he.PALETTE[id].name}</span>
          </label>
        ))}
      </fieldset>
      <div className="custom-colour">
        <label className="custom-colour__pick">
          <input
            type="color" value={look.accent ?? he.PALETTE[look.palette].color}
            onChange={(e) => onChange({ ...look, accent: e.currentTarget.value.toLowerCase() }, 'accent')}
          />
          <span>{he.theme.custom}</span>
        </label>
        {look.accent ? <button type="button" className="btn btn--text btn--sm" onClick={() => onChange({ ...look, accent: null })}>{he.theme.customClear}</button> : null}
        <p className="footnote">{he.theme.customHelp}</p>
      </div>
      <Choice legend={he.theme.font} value={look.font} options={[['modern', he.theme.modern], ['classic', he.theme.classic]]} onChange={(font) => onChange({ ...look, font })} />
      <label className="check-line">
        <input type="checkbox" checked={look.masthead} onChange={(e) => onChange({ ...look, masthead: e.currentTarget.checked })} />
        <span>{hp.brand.masthead}</span>
      </label>
      {look.masthead ? (
        <div className="logo-field">
          <PictureSlot
            picture={look.logo} alt={hp.brand.logoAlt(businessName)} label={hp.brand.addLogo} dialogTitle={hp.picker.logoTitle}
            onPick={(p) => onChange({ ...look, logo: toFacts(p) })} onRemove={() => onChange({ ...look, logo: null })}
          />
          <p className="footnote">{hp.brand.logoHelp}</p>
        </div>
      ) : null}
    </>
  );
}
