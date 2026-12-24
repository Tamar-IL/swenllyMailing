/** How people join. The consent mode is shown with the reason it is not a switch here (D8), and the database enforces the same. */
import { Link } from 'react-router-dom';
import { CopyButton, TextArea } from '../../components/primitives.tsx';
import { InfoStrip, Section } from '../../components/status.tsx';
import { Machine } from '../../lib/bidi.tsx';
import { account as ac } from '../../i18n/index.ts';
import { main as he } from '../../i18n/index.ts';
import { useSettingsForm, type SectionProps } from './useSettingsForm.tsx';

const WELCOME_TEXT_MAX = 400;

export function SignupSection(props: SectionProps) {
  const { view } = props;
  const { v, set, error, footer } = useSettingsForm(props);
  const double = view.tenant.consentMode === 'double_opt_in';
  return (
    <>
      <Section title={ac.signup.addresses}>
        <ul className="address-list">
          {view.addresses.map((a) => (
            <li key={a.kind}>
              <span className="address-list__purpose">{a.kind === 'subscribe' ? he.settings.addressSubscribe : he.settings.addressBare}</span>
              <span className="with-copy"><Machine value={a.address} /><CopyButton value={a.address} label={he.shell.copy} toastMessage={he.shell.copied} /></span>
            </li>
          ))}
        </ul>
        <p><Link to="/signup-kit">{ac.signup.kit}</Link></p>
      </Section>
      <Section title={ac.signup.how}>
        <p className="setting-current">{he.interpolate(he.settings.consentCurrent, { mode: double ? `${he.consentMode.double} ${he.consentMode.recommended}` : he.consentMode.single }).join('')}</p>
        <p className="field__help">{double ? he.settings.consentDouble : he.settings.consentSingle}</p>
        <InfoStrip tone="warn">{he.settings.consentSupportAssisted}</InfoStrip>
        <p className="field__help">{he.settings.consentNoRetroactive}</p>
      </Section>
      <Section title={ac.signup.welcome}>
        <TextArea
          label={he.settings.welcomeText} help={he.interpolate(he.settings.welcomeTextHelp, { n: WELCOME_TEXT_MAX }).join('')} rows={4} maxLength={WELCOME_TEXT_MAX}
          value={v.welcomeText ?? ''} error={error('welcomeText')} onChange={(e) => set('welcomeText', e.currentTarget.value === '' ? null : e.currentTarget.value)}
        />
      </Section>
      {footer}
    </>
  );
}
