/** Settings: the owner's look, and a real message in it. */
import { useEffect, useState } from 'react';
import { Button, ErrorState, Loading } from '../primitives.tsx';
import { Section } from '../status.tsx';
import { DesignFrame } from '../designer/DesignFrame.tsx';
import { LookFields } from '../designer/LookFields.tsx';
import { main as he } from '../../i18n/index.ts';
import { pictures as hp } from '../../i18n/index.ts';
import { api, type Brand, type BrandAnswer } from '../../lib/api.ts';
import { useQuery, useToast } from '../../lib/hooks.tsx';

export function BrandSection({ businessName }: { businessName: string }) {
  const toast = useToast();
  const stored = useQuery<BrandAnswer>('/api/brand');
  const [look, setLook] = useState<Brand | null>(null);
  const [changed, setChanged] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(false);
  const [version, setVersion] = useState(0);
  useEffect(() => { if (stored.data) setLook(stored.data.brand); }, [stored.data]);
  // Opened from a link to this part of a long screen that was still loading.
  useEffect(() => { if (look && window.location.hash === '#brand') document.getElementById('brand')?.scrollIntoView(); }, [look !== null]);   // eslint-disable-line react-hooks/exhaustive-deps

  const save = async () => {
    if (!look) return;
    setBusy(true); setError(false);
    try {
      const { logo, ...rest } = look;
      const out = await api<BrandAnswer>('/api/brand', { method: 'PATCH', body: { ...rest, logoPictureId: logo?.pictureId ?? null } });
      setLook(out.brand); setChanged(false); setVersion((v) => v + 1); toast(hp.brand.saved);
    } catch { setError(true); } finally { setBusy(false); }
  };
  return (
    <Section id="brand" title={hp.brand.title} description={hp.brand.description}>
      {stored.loading && !look ? <Loading label={he.shell.loading} /> : null}
      {stored.error ? <ErrorState title={he.errors.loadFailed} onRetry={stored.refetch} retryLabel={he.errors.retry} /> : null}
      {look ? (
        <div className="brand">
          <div className="brand__form">
            <LookFields look={look} businessName={businessName} onChange={(next) => { setLook(next); setChanged(true); }} />
            {error ? <p className="field__error" role="alert">{hp.brand.failed}</p> : null}
            <div className="row-actions">
              <Button variant="primary" loading={busy} onClick={() => void save()}>{hp.brand.save}</Button>
              {changed ? <span className="footnote" role="status">{hp.brand.unsaved}</span> : null}
            </div>
          </div>
          <div className="brand__sample">
            <p className="field__label">{hp.brand.sample}</p>
            <div className="brand__shot"><DesignFrame thumb src={`/api/design-gallery/preview?key=welcome&brand=1&v=${version}`} width={600} height={900} title={hp.brand.sample} /></div>
            {changed ? <p className="footnote">{hp.brand.sampleStale}</p> : null}
          </div>
        </div>
      ) : null}
    </Section>
  );
}
