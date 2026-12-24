/**
 * apps/web/src/pages/SignupKit.tsx — `/signup-kit`: everything an owner prints or pastes so people can join.
 * Joining is one email to the subscribe address; every item here is that address in a different form.
 */
import { useMemo } from 'react';
import { Link } from 'react-router-dom';
import { Machine } from '../lib/bidi.tsx';
import { Button, CopyButton } from '../components/primitives.tsx';
import { ScreenHeader } from '../components/status.tsx';
import { main as he } from '../i18n/index.ts';
import { growth as hg } from '../i18n/index.ts';
import { forms } from '../i18n/index.ts';
const kitLink = forms.kitLink;
import { mailtoButtonHtml, mailtoLink, QUIET, qrMatrix, qrPath, qrSvg } from '../lib/qr.ts';
import { useIsOwner, useMe } from '../lib/hooks.tsx';

/** The ready wordings, with the address on a line of its own so it cannot be bent by the Hebrew around it. */
export function kitTexts(name: string, address: string): { key: 'ad' | 'signature' | 'notice'; title: string; text: string }[] {
  const fill = (t: string): string => he.interpolate(t, { name, address }).join('');
  return [
    { key: 'ad', title: hg.kit.ad, text: fill(hg.kit.adText) },
    { key: 'signature', title: hg.kit.signature, text: fill(hg.kit.signatureText) },
    { key: 'notice', title: hg.kit.notice, text: fill(hg.kit.noticeText) },
  ];
}

export function downloadSvg(text: string): void {
  const url = URL.createObjectURL(new Blob([qrSvg(text)], { type: 'image/svg+xml' }));
  const a = document.createElement('a');
  a.href = url; a.download = 'signup-qr.svg';
  document.body.appendChild(a); a.click(); a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

export function SignupKitScreen() {
  const me = useMe();
  const owner = useIsOwner();
  const address = me.addresses.subscribe;
  const link = mailtoLink(address, hg.kit.mailSubject);
  const matrix = useMemo(() => qrMatrix(link), [link]);
  const size = matrix.length + QUIET * 2;
  const html = mailtoButtonHtml(address, hg.kit.mailSubject, hg.kit.buttonLabel);

  return (
    <div className="kit">
      <p className="kit__screen"><Link to="/subscribers" className="btn btn--text btn--sm">{hg.kit.back}</Link></p>
      <ScreenHeader title={hg.kit.title} />
      <p className="lead kit__screen">{hg.kit.intro}</p>

      <section className="card kit__address" aria-labelledby="kit-address">
        <h2 id="kit-address" className="kit__h">{hg.kit.addressTitle}</h2>
        <p className="kit__big"><Machine value={address} /><CopyButton value={address} label={hg.kit.copyAddress} toastMessage={he.shell.copied} size={44} /></p>
        {me.tenant.consentMode === 'double_opt_in' ? <p className="footnote">{hg.kit.confirmNote}</p> : null}
      </section>

      <section className="card kit__qr" aria-labelledby="kit-qr">
        <svg className="kit__code" viewBox={`0 0 ${size} ${size}`} role="img" aria-label={he.interpolate(hg.kit.qrAlt, { address }).join('')} shapeRendering="crispEdges">
          <rect width={size} height={size} fill="#fff" />
          <path d={qrPath(matrix)} fill="#000" />
        </svg>
        <div className="kit__qr-text">
          <h2 id="kit-qr" className="kit__h">{hg.kit.qrTitle}</h2>
          <p>{hg.kit.qrHelp}</p>
          <p className="kit__print-only"><Machine value={address} /></p>
          <div className="kit__actions">
            <Button variant="secondary" onClick={() => downloadSvg(link)}>{hg.kit.downloadQr}</Button>
            <Button variant="secondary" onClick={() => window.print()}>{hg.kit.print}</Button>
          </div>
        </div>
      </section>

      {owner ? (
        <section className="card kit__screen" aria-labelledby="kit-forms">
          <h2 id="kit-forms" className="kit__h">{kitLink.title}</h2>
          <p>{kitLink.body}</p>
          <p><Link to="/subscribers/forms" className="btn btn--secondary btn--md">{kitLink.go}</Link></p>
        </section>
      ) : null}

      <section className="section kit__screen" aria-labelledby="kit-texts">
        <h2 id="kit-texts" className="section__title">{hg.kit.textsTitle}</h2>
        <ul className="kit__texts">
          {kitTexts(me.tenant.displayName, address).map((t) => (
            <li key={t.key} className="card kit__text">
              <div className="kit__text-head">
                <h3 className="kit__h">{t.title}</h3>
                <CopyButton value={t.text} label={`${hg.kit.copyText}: ${t.title}`} toastMessage={hg.kit.textCopied} size={44} />
              </div>
              <p className="kit__pre" dir="rtl" lang="he">
                {t.text.split('\n').map((line, i) => (
                  // eslint-disable-next-line react/no-array-index-key
                  <span key={i}>{line.includes(address) ? <>{line.split(address)[0]}<bdi dir="ltr">{address}</bdi>{line.split(address)[1]}</> : line}</span>
                ))}
              </p>
            </li>
          ))}
        </ul>
      </section>

      <section className="card kit__screen" aria-labelledby="kit-button">
        <h2 id="kit-button" className="kit__h">{hg.kit.buttonTitle}</h2>
        <p>{hg.kit.buttonHelp}</p>
        <p><a className="kit__sample" href={link} lang="he">{hg.kit.buttonLabel}</a></p>
        <label className="visually-hidden" htmlFor="kit-html">{hg.kit.codeLabel}</label>
        <textarea id="kit-html" className="input textarea kit__html" dir="ltr" readOnly rows={4} value={html} onFocus={(e) => e.currentTarget.select()} />
        <p className="with-copy"><CopyButton value={html} label={hg.kit.copyCode} toastMessage={hg.kit.codeCopied} size={44} /><span>{hg.kit.copyCode}</span></p>
      </section>
    </div>
  );
}
