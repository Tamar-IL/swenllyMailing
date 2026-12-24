/**
 * The owner's words are saved while they are typed, one save at a time, and each save names the revision it was built on:
 * two windows on one form cannot quietly overwrite each other.
 */
import { useCallback, useEffect, useRef, useState } from 'react';
import { api, ApiError } from '../../lib/api.ts';
import type { FormContent } from '../../lib/forms.ts';

export type SaveState = 'saved' | 'saving' | 'failed' | 'conflict';
const PAUSE_MS = 700, RETRY_MS = 4000;

export function useDraft(id: string, start: { content: FormContent; rev: number; missing: string[] }, onError: (err: unknown) => void) {
  const [content, setContent] = useState(start.content);
  const [missing, setMissing] = useState(start.missing);
  const [state, setState] = useState<SaveState>('saved');
  /** The revision that is stored: the preview shows it, and publishing names it. */
  const [rev, setRev] = useState(start.rev);
  const latest = useRef(start.content), stored = useRef(start.rev), dirty = useRef(false), stopped = useRef(false), alive = useRef(true);
  const running = useRef<Promise<boolean> | null>(null);
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const report = useRef(onError);
  useEffect(() => { report.current = onError; });

  const save = useCallback(async (): Promise<boolean> => {
    clearTimeout(timer.current);
    // One at a time: a second save waits for the revision the first one makes.
    while (running.current) await running.current;
    if (stopped.current) return false;
    if (!dirty.current) return true;
    dirty.current = false;
    if (alive.current) setState('saving');
    const run = (async () => {
      try {
        const out = await api<{ rev: number; missing: string[] }>(`/api/forms/${id}/draft`, { method: 'POST', body: { content: latest.current, rev: stored.current } });
        stored.current = out.rev;
        if (alive.current) { setMissing(out.missing); setRev(out.rev); if (!dirty.current) setState('saved'); }
        return true;
      } catch (err) {
        dirty.current = true;
        if (err instanceof ApiError && err.code === 'form_changed_elsewhere') { stopped.current = true; if (alive.current) setState('conflict'); return false; }
        if (alive.current) {
          setState('failed'); report.current(err);
          // Only a broken line is worth trying again by itself; a refusal waits for the owner to change something.
          if (!(err instanceof ApiError) || err.status === 0 || err.status >= 500) timer.current = setTimeout(() => void save(), RETRY_MS);
        }
        return false;
      }
    })();
    running.current = run;
    const ok = await run;
    running.current = null;
    return ok;
  }, [id]);

  const change = useCallback((next: FormContent) => {
    latest.current = next; dirty.current = true;
    setContent(next);
    if (stopped.current) return;
    setState('saving');
    clearTimeout(timer.current);
    timer.current = setTimeout(() => void save(), PAUSE_MS);
  }, [save]);

  useEffect(() => {
    alive.current = true;
    const leaving = (e: BeforeUnloadEvent) => { if (dirty.current || running.current) e.preventDefault(); };
    window.addEventListener('beforeunload', leaving);
    return () => {
      window.removeEventListener('beforeunload', leaving);
      alive.current = false; clearTimeout(timer.current);
      // Leaving for another screen inside a second of typing must not lose the last words.
      if (dirty.current && !stopped.current) void save();
    };
  }, [save]);

  return { content, change, missing, state, rev, save, revOf: () => stored.current };
}
