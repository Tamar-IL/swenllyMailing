/**
 * apps/web/src/lib/campaigns.ts — the campaigns screen's data and its URL.
 *
 * The URL holds the whole view (tab, search, sort, filters), so Back, a reload and a shared link show the same list.
 * Types mirror apps/api/src/domain/dashboard/campaigns.ts.
 */
import { useCallback, useEffect, useRef, useState } from 'react';
import { api, ApiError, type BroadcastSummary } from './api.ts';
import { stripSubjectLabel } from './ft2.ts';

export const TABS = ['sent', 'drafts', 'outbox', 'archive'] as const;
export type CampaignTab = typeof TABS[number];
export type CampaignSort = 'newest' | 'oldest' | 'name';
export type StepState = { done: boolean; missing: string | null };
export type CampaignRow = BroadcastSummary & {
  tab: CampaignTab;
  internalName: string | null; folderId: string | null;
  designed: boolean; snippet: string | null; contentVersion: number;
  editedAt: string; cancelledAt: string | null; archivedAt: string | null; underReview: boolean; readyAt?: string | null; returnedAt?: string | null;
  audience: { kind: 'all' | 'group' | null; groupId: string | null; groupName: string | null; groupGone: boolean };
  steps: { content: StepState; audience: StepState; send: { ready: boolean; warnings: number } } | null;
  results: { sent: number; bounced: number; complained: number; unsubscribed: number; fileRequests: number } | null;
};
export type CampaignFolder = { id: string; name: string; campaigns: number };
export type CampaignPage = {
  rows: CampaignRow[]; nextCursor: string | null;
  counts: Record<CampaignTab, number>; matching: Record<CampaignTab, number>; paused: number; folders: CampaignFolder[];
};
export type BulkResult = { done: string[]; refused: { id: string; reason: string }[] };

// ---- the URL -------------------------------------------------------------------------------------------------------

export type CampaignView = {
  /** `null`: the address names no tab, and the screen picks the first one with something in it. */
  tab: CampaignTab | null;
  q: string; sort: CampaignSort | null; audience: string; folder: string; from: string; to: string;
};
const FILTERS = ['audience', 'folder', 'from', 'to'] as const;
const isDay = (v: string): boolean => /^\d{4}-\d{2}-\d{2}$/.test(v);

/** An address somebody edited or an old link: what cannot be read is ignored, never an error screen. */
export function readView(p: URLSearchParams): CampaignView {
  const get = (k: string): string => p.get(k) ?? '';
  const tab = get('tab'); const sort = get('sort');
  const id = (v: string, words: string[]): string => (words.includes(v) || /^[0-9a-f-]{36}$/i.test(v) ? v : '');
  return {
    tab: (TABS as readonly string[]).includes(tab) ? tab as CampaignTab : null,
    q: get('q').slice(0, 200),
    sort: sort === 'newest' || sort === 'oldest' || sort === 'name' ? sort : null,
    audience: id(get('audience'), ['all', 'unchosen']), folder: id(get('folder'), ['none']),
    from: isDay(get('from')) ? get('from') : '', to: isDay(get('to')) ? get('to') : '',
  };
}
export function viewQuery(v: CampaignView): string {
  const p = new URLSearchParams();
  for (const k of ['tab', 'q', 'sort', ...FILTERS] as const) { const value = v[k]; if (value) p.set(k, value); }
  return p.toString();
}
export const activeFilters = (v: CampaignView): number => FILTERS.filter((k) => v[k] !== '').length;
export const isNarrowed = (v: CampaignView): boolean => v.q.trim() !== '' || activeFilters(v) > 0;
export const defaultSort = (tab: CampaignTab): CampaignSort => (tab === 'outbox' ? 'oldest' : 'newest');

/** Which tab opens when the address names none: what was sent, or else where there is something to go on with. */
export const firstTab = (counts: CampaignPage['counts']): CampaignTab =>
  (counts.sent > 0 ? 'sent' : counts.outbox > 0 ? 'outbox' : counts.drafts > 0 ? 'drafts' : 'sent');

/** What the owner knows it by: the private name, or else the subject without the label every mailing carries. */
export const bareSubject = (row: { subject: string }): string => stripSubjectLabel(row.subject).trim();
export const rowName = (row: { internalName: string | null; subject: string }, noSubject: string): string =>
  row.internalName ?? (bareSubject(row) || noSubject);

// ---- loading -------------------------------------------------------------------------------------------------------

const PAGE = 20;

export type Campaigns = {
  page: CampaignPage | null; error: ApiError | null; loading: boolean;
  loadingMore: boolean; moreFailed: boolean;
  /** The rows are still those of the previous search in this tab. */
  stale: boolean;
  more: () => void;
  /** Read again, keeping as many rows as are on the screen. */
  reload: () => void;
};

export function useCampaigns(query: string, pollMs?: number): Campaigns {
  const [state, setState] = useState<{ query: string; page: CampaignPage } | null>(null);
  const [error, setError] = useState<ApiError | null>(null);
  const [loading, setLoading] = useState(true);
  const [loadingMore, setLoadingMore] = useState(false);
  const [moreFailed, setMoreFailed] = useState(false);
  /** Every read takes a number; an answer is used only if nothing newer was asked since. */
  const latest = useRef(0);
  const shown = useRef(0);
  const current = state?.query === query ? state.page : null;
  shown.current = current?.rows.length ?? 0;

  const load = useCallback(async (quiet: boolean) => {
    const mine = ++latest.current;
    if (!quiet) setLoading(true);
    setLoadingMore(false);
    try {
      const want = Math.max(PAGE, shown.current);
      let page = await api<CampaignPage>(`/api/campaigns?${query}&limit=${Math.min(want, 100)}`);
      // The server gives at most 100 at a time; only a longer list than that needs more than one read.
      while (want > 100 && page.nextCursor !== null && page.rows.length < want && mine === latest.current) {
        const next = await api<CampaignPage>(`/api/campaigns?${query}&limit=100&cursor=${encodeURIComponent(page.nextCursor)}`);
        page = { ...next, rows: merge(page.rows, next.rows) };
      }
      if (mine !== latest.current) return;
      setState({ query, page }); setError(null); setMoreFailed(false);
    } catch (err) {
      // A failed background read keeps the list that is on the screen.
      if (mine === latest.current && !quiet) setError(err instanceof ApiError ? err : new ApiError(0, 'error', ''));
    } finally { if (mine === latest.current) setLoading(false); }
  }, [query]);

  useEffect(() => {
    void load(false);
    const timer = pollMs === undefined ? undefined : setInterval(() => void load(true), pollMs);
    return () => { latest.current += 1; if (timer) clearInterval(timer); };
  }, [load, pollMs]);

  const more = useCallback(async () => {
    const cursor = current?.nextCursor;
    if (!cursor || !current || loadingMore) return;
    const mine = ++latest.current;
    setLoadingMore(true); setMoreFailed(false);
    try {
      const next = await api<CampaignPage>(`/api/campaigns?${query}&limit=${PAGE}&cursor=${encodeURIComponent(cursor)}`);
      if (mine === latest.current) setState({ query, page: { ...next, rows: merge(current.rows, next.rows) } });
    } catch { if (mine === latest.current) setMoreFailed(true); }
    finally { if (mine === latest.current) { setLoadingMore(false); setLoading(false); } }
  }, [current, loadingMore, query]);

  return {
    // While another view loads, its predecessor's counts stay on the tabs. Its rows stay (dimmed) only within the same tab,
    // so a search does not blink on every letter and one tab's rows never appear under another.
    page: current ?? (state ? { ...state.page, ...(sameTab(state.query, query) ? { nextCursor: null } : { rows: [], nextCursor: null }) } : null),
    stale: current === null && state !== null,
    error, loading: loading || (state !== null && current === null && error === null), loadingMore, moreFailed,
    more: () => void more(), reload: () => void load(true),
  };
}

const sameTab = (a: string, b: string): boolean => new URLSearchParams(a).get('tab') === new URLSearchParams(b).get('tab');

/** A row that moved between two pages is kept once, in its newest form. */
function merge(a: CampaignRow[], b: CampaignRow[]): CampaignRow[] {
  const fresh = new Set(b.map((r) => r.id));
  return [...a.filter((r) => !fresh.has(r.id)), ...b];
}
