/** Which mails the owner gets. What stopped, failed or concerns access is listed as always sent: there is no switch for it anywhere. */
import { Field } from '../../components/primitives.tsx';
import { Section } from '../../components/status.tsx';
import { useId } from 'react';
import { IconLock } from '../../components/icons.tsx';
import * as ac from '../../i18n/heAccount.ts';
import { useSettingsForm, type SectionProps } from './useSettingsForm.tsx';

const t = ac.notifications;

function Toggle({ label, help, checked, onChange }: { label: string; help: string; checked: boolean; onChange: (v: boolean) => void }) {
  const id = useId();
  return (
    <div className="toggle">
      <input id={id} type="checkbox" role="switch" className="toggle__input" checked={checked} aria-describedby={`${id}-help`} onChange={(e) => onChange(e.currentTarget.checked)} />
      <label htmlFor={id} className="toggle__label">{label}</label>
      <span id={`${id}-help`} className="field__help toggle__help">{help}</span>
    </div>
  );
}

export function NotificationsSection(props: SectionProps) {
  const { v, set, footer } = useSettingsForm(props);
  return (
    <>
      <Section title={t.digest} description={t.about(props.view.tenant.ownerEmail)}>
        <Toggle label={t.digest} help={t.digestHelp} checked={v.digestEnabled} onChange={(x) => set('digestEnabled', x)} />
        {v.digestEnabled ? (
          <div className="toggle__more">
            <Field label={t.hour} help={t.hourHelp(ac.clockOf(v.timezone))}>
              {({ id, describedBy }) => (
                <select id={id} className="input input--short" aria-describedby={describedBy} value={v.digestHourLocal} onChange={(e) => set('digestHourLocal', Number(e.currentTarget.value))}>
                  {Array.from({ length: 24 }, (_, h) => <option key={h} value={h}>{t.hourOption(h)}</option>)}
                </select>
              )}
            </Field>
          </div>
        ) : null}
      </Section>
      <Section title={t.events}>
        <Toggle label={t.done} help={t.doneHelp} checked={v.notifyDone} onChange={(x) => set('notifyDone', x)} />
        <Toggle label={t.newSubscribers} help={t.newSubscribersHelp} checked={v.notifyNewSubscribers} onChange={(x) => set('notifyNewSubscribers', x)} />
        <Toggle label={t.import} help={t.importHelp} checked={v.notifyImport} onChange={(x) => set('notifyImport', x)} />
        <Toggle label={t.trouble} help={t.troubleHelp} checked={v.notifyTrouble} onChange={(x) => set('notifyTrouble', x)} />
      </Section>
      <Section title={t.always}>
        <ul className="always-list">{t.alwaysList.map((x) => <li key={x}><IconLock size={18} />{x}</li>)}</ul>
      </Section>
      {footer}
    </>
  );
}
