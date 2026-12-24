/** The owner's saved look. Until it is known, or when there is none, a message starts plain. */
import type { Brand, BrandAnswer } from '../../lib/api.ts';
import { useQuery } from '../../lib/hooks.tsx';

export function useBrand(): { answer: BrandAnswer | null; look: Brand | null } {
  const answer = useQuery<BrandAnswer>('/api/brand').data;
  return { answer, look: answer?.saved ? answer.brand : null };
}
