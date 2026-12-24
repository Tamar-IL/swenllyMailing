/** Business details, and the end of every message exactly as the readers get it: the text comes from the function that writes the real one. */
import { useEffect, useState } from 'react';
import { Button, Field, TextField } from '../../components/primitives.tsx';
import { Section } from '../../components/status.tsx';
import { Machine } from '../../lib/bidi.tsx';
import { account as ac } from '../../i18n/index.ts';
import { main as he } from '../../i18n/index.ts';
import { useQuery } from '../../lib/hooks.tsx';
import { useSettingsForm, type Fields, type SectionProps } from './useSettingsForm.tsx';

/** What the footer's identity line could say. The name is left out: the footer prints it by itself. Offered, never filled in silently. */
export const suggestLine = (v: Pick<Fields, 'contactPerson' | 'address' | 'phone'>): string =>
  (v.address.trim() === '' && v.phone.trim() === '' ? '' : [v.contactPerson, v.address, v.phone].map((x) => x.trim()).filter(Boolean).join(' · ').slice(0, 200));

function useLater<T>(value: T, ms: number): T {
  const [late, setLate] = useState(value);
  useEffect(() => { const t = setTimeout(() => setLate(value), ms); return () => clearTimeout(t); }, [value, ms]);
  return late;
}

export function FooterPreview({ v, replyTo }: { v: Pick<Fields, 'displayName' | 'senderIdentityLine' | 'unsubscribeIntro'>; replyTo: string }) {
  const wanted = `/api/settings/footer?${new URLSearchParams({ displayName: v.displayName, senderIdentityLine: v.senderIdentityLine, unsubscribeIntro: v.unsubscribeIntro }).toString()}`;
  const path = useLater(wanted, 300);
  const footer = useQuery<{ footer: string }>(path);
  // The address in the middle of the text is personal to each reader; the sample token the server fills in would only puzzle.
  const stale = path !== wanted || footer.loading;
  return (
    <figure className="footer-preview">
      <figcaption className="field__label">{ac.business.preview}</figcaption>
      <p className="footer-preview__from"><bdi dir="auto">{he.interpolate(he.settings.displayNamePreview, { name: v.displayName.trim() || '…' }).join('')}</bdi> <Machine value={replyTo} /></p>
      {footer.error && !stale ? <p className="field__error" role="alert">{ac.business.previewFailed}</p>
        : <pre className={`footer-preview__text${stale ? ' is-stale' : ''}`} dir="rtl" lang="he" aria-busy={stale}>{footer.data ? footer.data.footer.replace(/\+unsub-[a-z0-9]+@/g, '+unsub-…@') : ac.business.previewStale}</pre>}
    </figure>
  );
}

export function BusinessSection(props: SectionProps) {
  const { v, set, error, footer } = useSettingsForm(props);
  const idea = suggestLine(v);
  return (
    <>
      <Section description={ac.business.detailsAbout}>
        <div className="form-grid">
          <TextField label={he.settings.displayName} value={v.displayName} maxLength={120} required error={error('displayName')} onChange={(e) => set('displayName', e.currentTarget.value)} />
          <TextField label={ac.business.contact} help={ac.business.contactHelp} value={v.contactPerson} maxLength={120} error={error('contactPerson')} onChange={(e) => set('contactPerson', e.currentTarget.value)} />
          <TextField label={ac.business.address} value={v.address} maxLength={200} error={error('address')} onChange={(e) => set('address', e.currentTarget.value)} />
          <TextField label={ac.business.phone} type="tel" dir="ltr" value={v.phone} maxLength={40} error={error('phone')} onChange={(e) => set('phone', e.currentTarget.value)} />
          <TextField label={ac.business.website} help={ac.business.websiteHelp} inputMode="url" dir="ltr" value={v.website} maxLength={200} error={error('website')} onChange={(e) => set('website', e.currentTarget.value)} />
          <Field label={ac.business.zone} error={error('timezone')}>
            {({ id, describedBy }) => (
              <select id={id} className="input" aria-describedby={describedBy} value={v.timezone} onChange={(e) => set('timezone', e.currentTarget.value)}>
                {ac.zones[v.timezone] ? null : <option value={v.timezone}>{v.timezone}</option>}
                {Object.entries(ac.zones).map(([zone, place]) => <option key={zone} value={zone}>{place}</option>)}
              </select>
            )}
          </Field>
        </div>
        <p className="field__help">{ac.business.zoneHelp}</p>
      </Section>
      <Section title={ac.business.footer} description={ac.business.footerAbout}>
        <TextField
          label={he.settings.identityLine} value={v.senderIdentityLine} maxLength={200}
          help={v.senderIdentityLine.trim() === '' ? <strong>{ac.business.missingLine}</strong> : undefined} error={error('senderIdentityLine')}
          onChange={(e) => set('senderIdentityLine', e.currentTarget.value)}
        />
        {idea !== '' && idea !== v.senderIdentityLine.trim() ? (
          <div className="suggest"><bdi dir="auto">{ac.business.suggested(idea)}</bdi><Button variant="secondary" size="sm" onClick={() => set('senderIdentityLine', idea)}>{ac.business.suggest}</Button></div>
        ) : null}
        <FooterPreview v={v} replyTo={props.view.tenant.ownerEmail} />
        <p className="footnote">{ac.business.locked}</p>
      </Section>
      {footer}
    </>
  );
}
