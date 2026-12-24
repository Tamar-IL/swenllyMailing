/** The library, a page at a time: search starts again from the first page, "more" adds the next one. */
import { useEffect, useState } from 'react';
import { api, type PictureList, type PictureView } from '../../lib/api.ts';
import { useQuery } from '../../lib/hooks.tsx';

const TYPING_MS = 250;

export function usePictures() {
  const [typed, setTyped] = useState('');
  const [q, setQ] = useState('');
  const [extra, setExtra] = useState<PictureView[]>([]);
  const [more, setMore] = useState(false);
  const [moreFailed, setMoreFailed] = useState(false);
  useEffect(() => { const t = setTimeout(() => setQ(typed.trim()), TYPING_MS); return () => clearTimeout(t); }, [typed]);
  const first = useQuery<PictureList>(`/api/pictures?q=${encodeURIComponent(q)}`);
  useEffect(() => { setExtra([]); }, [first.data]);
  const pictures = [...new Map([...(first.data?.pictures ?? []), ...extra].map((p) => [p.id, p])).values()];
  const loadMore = async () => {
    setMore(true); setMoreFailed(false);
    try {
      const next = await api<PictureList>(`/api/pictures?q=${encodeURIComponent(q)}&offset=${pictures.length}`);
      setExtra((x) => [...x, ...next.pictures]);
    } catch { setMoreFailed(true); } finally { setMore(false); }
  };
  return {
    typed, setTyped, q, pictures, total: first.data?.total ?? 0, limits: first.data?.limits ?? null, loaded: first.data !== null, loading: first.loading, error: first.error,
    refetch: first.refetch, loadMore, loadingMore: more, moreFailed, hasMore: pictures.length < (first.data?.total ?? 0),
  };
}
