/** One picture of the library: its name, its words, where it appears, and taking it out. */
import { useState } from 'react';
import { Button, Modal, TextArea, TextField } from '../primitives.tsx';
import { problemWords } from './PictureAdder.tsx';
import { pictures as hp } from '../../i18n/index.ts';
import { api, type PictureDetail, type PictureUse, type PictureView } from '../../lib/api.ts';
import { formatBytes } from '../../lib/format.ts';
import { OwnerOnly, useQuery, useToast } from '../../lib/hooks.tsx';
import { imageUrl, problemCode } from '../../lib/pictures.ts';
import { ScreenLink } from '../refused.tsx';

const useLink = (u: PictureUse): string => (u.kind === 'brand' ? '/settings/brand' : u.kind === 'template' ? `/broadcasts/templates/${u.id}`
  : u.kind === 'form' ? `/subscribers/forms/${u.id}`
  : u.status === 'draft' ? `/broadcasts/new?draft=${u.id}` : `/broadcasts/${u.id}`);

export function PictureDetails({ picture, onClose, onChanged }: { picture: PictureView; onClose: () => void; onChanged: () => void }) {
  const toast = useToast();
  const more = useQuery<PictureDetail>(`/api/pictures/${picture.id}`);
  const [name, setName] = useState(picture.name);
  const [alt, setAlt] = useState(picture.altText);
  const [asking, setAsking] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const uses = more.data?.uses ?? [];
  const run = async (work: () => Promise<string>) => {
    setBusy(true); setError(null);
    try { toast(await work()); onChanged(); onClose(); }
    catch (err) { const code = problemCode(err); setError(hp.problems[code] && code !== 'other' ? problemWords(code) : hp.detail.failed); setBusy(false); }
  };
  const save = () => run(async () => { await api(`/api/pictures/${picture.id}`, { method: 'PATCH', body: { name, altText: alt } }); return hp.detail.saved; });
  const remove = () => run(async () => {
    const out = await api<{ kept: boolean }>(`/api/pictures/${picture.id}`, { method: 'DELETE' });
    return out.kept ? hp.detail.removedKept : hp.detail.removed;
  });

  if (asking) {
    const inMessages = uses.some((u) => u.kind === 'broadcast' || u.kind === 'template');
    return (
      <Modal open title={hp.detail.removeTitle} onClose={() => setAsking(false)} footer={(
        <>
          <Button variant="secondary" onClick={() => setAsking(false)}>{hp.detail.keep}</Button>
          <Button variant="destructive" loading={busy} onClick={() => void remove()}>{hp.detail.removeConfirm}</Button>
        </>
      )}>
        {inMessages || uses.length === 0 || uses.every((u) => u.kind === 'brand') ? <p>{inMessages ? hp.detail.removeUsed : hp.detail.removeUnused}</p> : null}
        {uses.some((u) => u.kind === 'brand') ? <p>{hp.detail.removeLogo}</p> : null}
        {uses.some((u) => u.kind === 'form') ? <p>{hp.detail.removeForm}</p> : null}
        {error ? <p className="field__error" role="alert">{error}</p> : null}
      </Modal>
    );
  }
  return (
    <Modal open title={hp.detail.title} width={640} onClose={onClose} footer={(
      <>
        {/* Not before the uses are known: the confirmation must say what will happen. */}
        <OwnerOnly><Button variant="quiet" className="picture-details__remove" {...(more.data ? {} : { loading: more.loading })} onClick={() => { setError(null); setAsking(true); }}>{hp.detail.remove}</Button></OwnerOnly>
        <Button variant="secondary" onClick={onClose}>{hp.detail.cancel}</Button>
        <Button variant="primary" loading={busy} onClick={() => void save()}>{hp.detail.save}</Button>
      </>
    )}>
      <div className="picture-details">
        <div className="picture-details__shot"><img src={imageUrl(picture.id)} alt={picture.altText} /></div>
        <div className="picture-details__form">
          <TextArea label={hp.detail.alt} help={hp.detail.altHelp} rows={3} maxLength={200} value={alt} onChange={(e) => setAlt(e.currentTarget.value)} data-autofocus />
          <TextField label={hp.detail.name} value={name} maxLength={120} onChange={(e) => setName(e.currentTarget.value)} />
          <p className="footnote">{hp.detail.dimensions(picture.width, picture.height)} · <bdi>{formatBytes(picture.sizeBytes)}</bdi></p>
          {picture.usedIn > 0 && alt !== picture.altText ? <p className="footnote">{hp.detail.altKept}</p> : null}
          {error ? <p className="field__error" role="alert">{error}</p> : null}
        </div>
      </div>
      <h4 className="picture-details__uses">{hp.detail.uses}</h4>
      {more.data && uses.length === 0 ? <p className="muted">{hp.detail.usesNone}</p> : null}
      <ul className="picture-uses">
        {uses.map((u) => (
          <li key={`${u.kind}${u.id}`}><span className="chip-neutral">{hp.detail.use[u.kind]}</span>{u.kind === 'brand' ? null : <ScreenLink to={useLink(u)} dir="auto" instead={<bdi>{u.title || hp.detail.untitled}</bdi>}>{u.title || hp.detail.untitled}</ScreenLink>}</li>
        ))}
      </ul>
      {more.data && more.data.usesTotal > uses.length ? <p className="muted">{hp.detail.usesMore(more.data.usesTotal - uses.length)}</p> : null}
    </Modal>
  );
}
