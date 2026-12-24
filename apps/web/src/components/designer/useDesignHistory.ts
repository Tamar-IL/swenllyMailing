/** The design being edited, with undo and redo. `designRef` is current at once, for the autosave queue. */
import { useCallback, useRef, useState } from 'react';
import type { EmailDesign } from '../../lib/api.ts';
import { pushHistory, redo, startHistory, undo, type History } from '../../lib/design.ts';

export type DesignHistory = {
  design: EmailDesign | null;
  designRef: { current: EmailDesign | null };
  /** `key` groups quick edits of one field into one undo step. */
  set: (next: EmailDesign | null, key?: string) => void;
  /** Loading a stored design is not something to undo. */
  reset: (design: EmailDesign | null) => void;
  undo: () => void;
  redo: () => void;
  canUndo: boolean;
  canRedo: boolean;
};

export function useDesignHistory(): DesignHistory {
  const [history, setHistory] = useState<History>(() => startHistory());
  const ref = useRef(history);
  const designRef = useRef<EmailDesign | null>(null);
  const apply = useCallback((f: (h: History) => History) => {
    ref.current = f(ref.current);
    designRef.current = ref.current.present;
    setHistory(ref.current);
  }, []);
  return {
    design: history.present,
    designRef,
    set: useCallback((next, key) => apply((h) => pushHistory(h, next, key ?? null, Date.now())), [apply]),
    reset: useCallback((d) => apply(() => startHistory(d)), [apply]),
    undo: useCallback(() => apply(undo), [apply]),
    redo: useCallback(() => apply(redo), [apply]),
    canUndo: history.past.length > 0,
    canRedo: history.future.length > 0,
  };
}
