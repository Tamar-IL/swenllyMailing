/** Every way to hand the form out: the link, a code to scan, ready texts, and a piece of code for a site. */
import { useMemo } from 'react';
import { Link } from 'react-router-dom';
import { Machine } from '../../lib/bidi.tsx';
import { Button, CopyButton, ErrorState, Loading } from '../primitives.tsx';
import { InfoStrip } from '../status.tsx';
import { downloadSvg } from '../../pages/SignupKit.tsx';
import { QUIET, qrMatrix, qrPath } from '../../lib/qr.ts';
import { formPath, type FormShare, type FormView } from '../../lib/forms.ts';
import { useMe, useQuery } from '../../lib/hooks.tsx';
import { forms as t } from '../../i18n/index.ts';

/** A ready text keeps its lines, and an address in it is not bent by the Hebrew around it. */
const Lines = ({ text, machine }: { text: string; machine: readonly string[] }) => (
  <p className="kit__pre form-text">{text.split('\n').map((line, i) => <span key={i}>{machine.includes(line) ? <bdi dir="ltr">{line}</bdi> : line === '' ? '\u00a0' : line}</span>)}</p>
);

export function SharePanel({ form }: { form: FormView }) {
  const me = useMe();
  const open = form.status === 'active' || form.status === 'paused';
  const share = useQuery<FormShare>(open ? `/api/forms/${form.id}/share` : null);
  const url = share.data?.url ?? form.url;
  const matrix = useMemo(() => qrMatrix(url), [url]);
  const size = matrix.length + QUIET * 2;
  if (!open) return <InfoStrip>{form.status === 'draft' ? t.share.draft : t.share.archived} {form.status === 'draft' ? <Link to={formPath(form.id)}>{t.share.goEdit}</Link> : null}</InfoStrip>;
  if (share.error) return <ErrorState title={t.share.failed} onRetry={share.refetch} retryLabel={t.editor.reload} />;
  if (!share.data) return <Loading label={t.editor.loading} />;
  const s = share.data;
  const texts = [
    { key: 'whatsapp', title: t.share.whatsapp, text: t.share.whatsappText(s.business, s.title, s.url, s.mailAddress) },
    { key: 'print', title: t.share.print, text: t.share.printText(s.business, s.url, s.mailAddress) },
  ];
  return (
    <div className="form-share">
      {form.status === 'paused' && !form.pausedReason ? <InfoStrip tone="warn">{t.share.paused}</InfoStrip> : null}
      <section className="card" aria-labelledby="form-link">
        <h2 id="form-link" className="kit__h">{t.share.link}</h2>
        <p className="form-share__link"><Machine value={s.url} /><CopyButton value={s.url} label={t.share.copy} toastMessage={t.share.copied} size={44} /></p>
        <p className="footnote">{t.share.linkHelp}</p>
        <p><a className="btn btn--secondary btn--md" href={s.url} target="_blank" rel="noopener noreferrer">{t.share.open}<span className="visually-hidden"> {t.share.newTab}</span></a></p>
        <p className="footnote">{t.share.tryIt(me.user.email)}</p>
      </section>
      <section className="card kit__qr" aria-labelledby="form-qr">
        <svg className="kit__code" viewBox={`0 0 ${size} ${size}`} role="img" aria-label={t.share.qrAlt(s.url)} shapeRendering="crispEdges">
          <rect width={size} height={size} fill="#fff" /><path d={qrPath(matrix)} fill="#000" />
        </svg>
        <div className="kit__qr-text">
          <h2 id="form-qr" className="kit__h">{t.share.qr}</h2>
          <p>{t.share.qrHelp}</p>
          <Button variant="secondary" onClick={() => downloadSvg(s.url)}>{t.share.download}</Button>
        </div>
      </section>
      <section aria-labelledby="form-texts" className="form-share__wide">
        <h2 id="form-texts" className="section__title">{t.share.texts}</h2>
        <ul className="form-share__texts">
          {texts.map((x) => (
            <li key={x.key} className="card">
              <div className="kit__text-head"><h3 className="kit__h">{x.title}</h3><CopyButton value={x.text} label={t.share.copyText(x.title)} toastMessage={t.share.copied} size={44} /></div>
              <Lines text={x.text} machine={[s.url, s.mailAddress]} />
            </li>
          ))}
        </ul>
      </section>
      <section className="card form-share__wide" aria-labelledby="form-site">
        <h2 id="form-site" className="kit__h">{t.share.site}</h2>
        <p>{t.share.siteHelp}</p>
        <label className="visually-hidden" htmlFor="form-html">{t.share.code}</label>
        <textarea id="form-html" className="input textarea kit__html" dir="ltr" readOnly rows={9} value={s.html} onFocus={(e) => e.currentTarget.select()} />
        <p className="with-copy"><CopyButton value={s.html} label={t.share.copyCode} toastMessage={t.share.copied} size={44} /><span>{t.share.copyCode}</span></p>
        <p className="footnote">{t.share.siteVersion}</p>
      </section>
    </div>
  );
}
