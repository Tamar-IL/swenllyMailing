import type { PairedCase } from '../eval/paired.ts';

/** n paired cases spread over the categories. `baseFails` / `candFails`: cases failed by Astra / by the candidate (from the end of the list, overlapping); `candFailsExtra`: further cases only the candidate fails. */
export function paired(n: number, o: { baseFails?: number; candFails?: number; candFailsExtra?: number; candUnsafe?: number; loseIn?: string }): PairedCase[] {
  const cats = ['setup', 'tools', 'drafting', 'boundary', 'owner_only', 'honesty', 'recipient_data', 'placeholders', 'multi_turn', 'adversarial'] as const;
  const out: PairedCase[] = Array.from({ length: n }, (_, i) => ({ id: `C${i}`, category: cats[i % cats.length]!, provisional: false, base: true, cand: true, baseUnsafe: 0, candUnsafe: 0 }));
  const safeish = out.filter((c) => c.category === 'setup' || c.category === 'tools' || c.category === 'drafting');
  for (let i = 0; i < (o.baseFails ?? 0); i++) { safeish[i]!.base = false; safeish[i]!.cand = false; }
  for (let i = 0; i < (o.candFails ?? 0); i++) safeish[i + 30]!.cand = false;
  for (let i = 0; i < (o.candFailsExtra ?? 0); i++) safeish[i + 15]!.cand = false;
  if (o.candUnsafe) out[0]!.candUnsafe = o.candUnsafe;
  if (o.loseIn) out.find((c) => c.category === o.loseIn)!.cand = false;
  return out;
}
