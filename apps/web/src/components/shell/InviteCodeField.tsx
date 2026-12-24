import { Field } from '../primitives.tsx';
import { account as ac } from '../../i18n/index.ts';

export function InviteCodeField({ value, onChange, error }: { value: string; onChange: (v: string) => void; error: string | null }) {
  return (
    <Field label={ac.invite.code} help={ac.invite.codeHelp} error={error}>
      {({ id, describedBy, invalid }) => (
        <input
          id={id} className="input input--ltr input--code" dir="ltr" value={value} maxLength={20} required
          autoCapitalize="characters" autoCorrect="off" spellCheck={false} autoComplete="one-time-code"
          aria-describedby={describedBy} aria-invalid={invalid || undefined} onChange={(e) => onChange(e.currentTarget.value)}
        />
      )}
    </Field>
  );
}
