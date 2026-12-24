/** How people leave. The instruction itself is fixed; the owner adds words before it, and may ask why after it is done. */
import { Link } from 'react-router-dom';
import { Checkbox, TextArea } from '../../components/primitives.tsx';
import { Section } from '../../components/status.tsx';
import { Machine } from '../../lib/bidi.tsx';
import * as ac from '../../i18n/heAccount.ts';
import * as he from '../../i18n/he.ts';
import { FooterPreview } from './Business.tsx';
import { useSettingsForm, type SectionProps } from './useSettingsForm.tsx';

/** Read-only, so the owner knows what is recognised. Mirrors `apps/api/src/lib/hebrew.ts`. */
const UNSUBSCRIBE_WORDS = ['הסר', 'הסרה', 'להסיר', 'הסירו', 'ביטול', 'unsubscribe', 'stop'];

export function RemovalSection(props: SectionProps) {
  const { view } = props;
  const { v, set, error, footer } = useSettingsForm(props);
  return (
    <>
      <Section title={ac.removal.how}>
        <p className="field__label">{he.settings.unsubscribeAddressLabel}</p>
        <Machine value={`cust-${view.tenant.slug}+unsub-…@${view.addresses[0]?.address.split('@')[1] ?? ''}`} />
        <p className="field__help">{he.settings.unsubscribeAddressHelp}</p>
        <p className="field__label">{he.settings.unsubscribeWords}</p>
        <ul className="word-list">{UNSUBSCRIBE_WORDS.map((w) => <li key={w}>{w}</li>)}</ul>
        <p className="field__help">{he.settings.unsubscribeWordsHelp}</p>
      </Section>
      <Section title={he.settings.unsubscribeIntro}>
        <TextArea label={he.settings.unsubscribeIntro} help={he.settings.unsubscribeIntroHelp} rows={2} maxLength={300} value={v.unsubscribeIntro} error={error('unsubscribeIntro')} onChange={(e) => set('unsubscribeIntro', e.currentTarget.value)} />
        <FooterPreview v={v} replyTo={view.tenant.ownerEmail} />
      </Section>
      <Section title={ac.removal.why}>
        <Checkbox label={ac.removal.ask} checked={v.askReason} onChange={(x) => set('askReason', x)} />
        <p className="field__help">{ac.removal.askHelp}</p>
        {v.askReason ? <figure className="footer-preview"><figcaption className="field__label">{ac.removal.sample}</figcaption><pre className="footer-preview__text">{ac.removal.sampleText}</pre></figure> : null}
        <p><Link to="/reports#reasons">{ac.removal.report}</Link></p>
      </Section>
      {footer}
    </>
  );
}
