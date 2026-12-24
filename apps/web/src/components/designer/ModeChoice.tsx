/** "A designed message or plain text?" The first decision, stated plainly. */
import { useId } from 'react';
import { designer as he } from '../../i18n/index.ts';

export type Mode = 'designed' | 'text';

export function ModeChoice({ value, onChange, disabled = false }: { value: Mode; onChange: (m: Mode) => void; disabled?: boolean }) {
  const name = useId();
  return (
    <fieldset className="mode-choice" disabled={disabled}>
      <legend>{he.mode.legend}</legend>
      {(['designed', 'text'] as const).map((m) => (
        <label key={m} className="mode-choice__opt">
          <input type="radio" name={name} checked={value === m} onChange={() => onChange(m)} aria-describedby={`${name}-${m}`} aria-label={he.mode[m]} />
          <span>
            <span className="mode-choice__name">{he.mode[m]}</span>
            <span className="mode-choice__help" id={`${name}-${m}`}>{m === 'designed' ? he.mode.designedHelp : he.mode.textHelp}</span>
          </span>
        </label>
      ))}
    </fieldset>
  );
}
