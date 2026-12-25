/** The look of the whole message: the owner's brand in one press, or colours, typeface and logo of its own. */
import { ScreenLink } from '../refused.tsx';
import { Button, TextField } from '../primitives.tsx';
import { IconChevron } from './icons.tsx';
import { LookFields } from './LookFields.tsx';
import { designer as he } from '../../i18n/index.ts';
import { pictures as hp } from '../../i18n/index.ts';
import type { Brand, BrandAnswer, EmailDesign } from '../../lib/api.ts';
import { wearsBrand, withBrand } from '../../lib/design.ts';
import { useToast } from '../../lib/hooks.tsx';

export function ThemePanel({ design, onChange, brand }: { design: EmailDesign; onChange: (next: EmailDesign, key?: string) => void; brand: BrandAnswer | null }) {
  const toast = useToast();
  const look: Brand = { palette: design.palette, accent: design.accent, font: design.font, masthead: design.masthead, logo: design.logo ?? null };
  return (
    <details className="theme-panel">
      <summary>
        <span>{he.theme.title}</span>
        <span className="theme-panel__dot" style={{ background: design.accent ?? he.PALETTE[design.palette].color }} aria-hidden />
        <IconChevron />
      </summary>
      <div className="theme-panel__body">
        {brand?.saved && !wearsBrand(design, brand.brand)
          ? <div><Button variant="secondary" size="sm" onClick={() => { onChange(withBrand(design, brand.brand)); toast(hp.brand.applied); }}>{hp.brand.apply}</Button></div> : null}
        {brand && !brand.saved ? <p className="footnote"><ScreenLink to="/settings/brand" target="_blank" rel="noopener">{hp.brand.setUp}</ScreenLink></p> : null}
        <LookFields look={look} onChange={(next, key) => onChange(withBrand(design, next), key)} />
        <TextField
          label={he.theme.preheader} help={he.theme.preheaderHelp} value={design.preheader} maxLength={150}
          onChange={(e) => onChange({ ...design, preheader: e.currentTarget.value }, 'preheader')}
        />
      </div>
    </details>
  );
}
