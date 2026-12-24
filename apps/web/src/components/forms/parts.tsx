/** The two pieces every part of the form's editor is made of. */
import type { ReactNode } from 'react';

export const Part = ({ title, children }: { title: string; children: ReactNode }) => (
  <fieldset className="card form-part"><legend className="form-part__title">{title}</legend>{children}</fieldset>
);
export const Tick = ({ checked, onChange, children, help }: { checked: boolean; onChange: (on: boolean) => void; children: ReactNode; help?: string }) => (
  <label className="check-line form-tick"><input type="checkbox" checked={checked} onChange={(ev) => onChange(ev.currentTarget.checked)} /><span>{children}{help ? <span className="form-tick__help">{help}</span> : null}</span></label>
);
