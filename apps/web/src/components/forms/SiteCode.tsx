/** The code for the owner's own site: where it goes, whether it changed since it was copied, and what whoever builds the site needs. */
import { useCallback } from 'react';
import { CopyButton } from '../primitives.tsx';
import { InfoStrip } from '../status.tsx';
import { api } from '../../lib/api.ts';
import { appears, type FormShare, type FormView } from '../../lib/forms.ts';
import { formatDateTime } from '../../lib/format.ts';
import { forms as t } from '../../i18n/index.ts';

const escape = (s: string): string => s.replace(/[&<>"]/g, (ch) => `&#${ch.charCodeAt(0)};`);

export function SiteCode({ form, share: s, owner, onNoted }: { form: FormView; share: FormShare; owner: boolean; onNoted: () => void }) {
  const own = appears(s.kind), w = t.share;
  /** The code on this screen, by its own mark: if the form changed meanwhile, this one is already the older. Only a convenience: a failure is not shown. */
  const noted = useCallback(() => { if (owner) void api(`/api/forms/${form.id}/code-copied`, { method: 'POST', body: { mark: s.mark } }).then(onNoted, () => {}); }, [owner, form.id, s.mark, onNoted]);
  const origin = new URL(s.url).origin;
  const [before, words, after] = [`<a href="${escape(s.url)}">`, form.content.button || s.title, '</a>'];
  const link = `${before}${escape(words)}${after}`;
  return (
    <section className="card form-share__wide form-site" aria-labelledby="form-site">
      <h2 id="form-site" className="kit__h">{s.kind === 'page' ? w.site : `${w.site}: ${t.kinds[s.kind].name}`}</h2>
      <p>{own ? w.siteAppears : w.siteHelp} {w.siteAfter}</p>
      {s.copied ? <InfoStrip tone={s.copied.same ? 'info' : 'warn'}>{(s.copied.same ? w.copiedSame : w.copiedOld)(formatDateTime(s.copied.at))}</InfoStrip> : null}
      {form.unpublishedChanges ? <p className="footnote">{w.notPublished}</p> : null}
      {s.leftOut.map((x) => <p key={x} className="footnote">{w.leftOut[x]}</p>)}
      <label className="visually-hidden" htmlFor="form-html">{w.code}</label>
      <textarea id="form-html" className="input textarea kit__html" dir="ltr" readOnly rows={own ? 6 : 9} value={s.html} onFocus={(e) => e.currentTarget.select()}
        onCopy={(e) => { const x = e.currentTarget; if (x.selectionStart === 0 && x.selectionEnd === x.value.length) noted(); }} />
      <p className="with-copy"><CopyButton value={s.html} label={w.copyCode} toastMessage={w.copied} size={44} onCopied={noted} /><span>{w.copyCode}</span></p>
      <p className="footnote">{w.siteStands}</p>
      {own ? (
        <>
          <h3 className="kit__h">{w.byButton}</h3>
          <p>{w.byButtonHelp}</p>
          <p className="form-share__link"><code className="form-site__link" dir="ltr"><bdi>{before}</bdi><bdi>{words}</bdi><bdi>{after}</bdi></code><CopyButton value={link} label={w.byButtonCopy} toastMessage={w.copied} size={44} /></p>
          <h3 className="kit__h">{w.good}</h3>
          <ul className="form-site__notes"><li>{w.goodCount}</li><li>{w.goodPause}</li><li>{w.goodAgain}</li></ul>
          <details className="form-site__builder">
            <summary>{w.builder}</summary>
            <p>{w.builderNone}</p>
            <p>{w.builderCsp}</p>
            <pre className="kit__pre" dir="ltr">{`script-src '${s.scriptHash}';\nform-action ${origin};`}</pre>
            {s.html.includes('data:image/') ? <><p>{w.builderPicture}</p><pre className="kit__pre" dir="ltr">img-src data:;</pre></> : null}
          </details>
        </>
      ) : null}
    </section>
  );
}
