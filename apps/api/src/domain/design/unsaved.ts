/**
 * apps/api/src/domain/design/unsaved.ts — designs that are being written and not saved, kept for a moment so they can be shown.
 *
 * The preview frame loads an address, and the dashboard's own policy lets nothing else carry an email's inline styles; a
 * design is far too long for an address. So the screen hands the design over, gets an id, and the frame asks for that id.
 * Kept in this process only: a restart, or a second web process, loses it, and the screen simply hands it over again on the
 * next change. Nothing here is a draft: what an owner keeps is only what they saved.
 */
import { randomUUID } from 'node:crypto';
import type { EmailDesign } from './model.ts';

type Kept = { tenantId: string; userId: string; design: EmailDesign; subject: string; at: number; size: number };

export function unsavedDesigns(limits = { perPerson: 6, bytes: 32_000_000, ms: 30 * 60_000 }) {
  /** Oldest first: a `Map` keeps the order things were put in. */
  const kept = new Map<string, Kept>();
  let bytes = 0;
  const drop = (id: string) => { const k = kept.get(id); if (k) { bytes -= k.size; kept.delete(id); } };
  return {
    keep(who: { tenantId: string; userId: string }, design: EmailDesign, subject: string, now: Date): string {
      const size = Buffer.byteLength(JSON.stringify(design)) + Buffer.byteLength(subject), id = randomUUID();
      for (const [old, k] of kept) if (now.getTime() - k.at > limits.ms) drop(old);
      // The one on screen, the one loading over it, and another tab or two.
      const own = [...kept].filter(([, k]) => k.userId === who.userId && k.tenantId === who.tenantId).map(([old]) => old);
      for (const old of own.slice(0, Math.max(0, own.length + 1 - limits.perPerson))) drop(old);
      kept.set(id, { ...who, design, subject, at: now.getTime(), size }); bytes += size;
      for (const old of kept.keys()) { if (bytes <= limits.bytes || old === id) break; drop(old); }
      return id;
    },
    /** Only for the person who handed it over, in the business they did it in. */
    find(who: { tenantId: string; userId: string }, id: string, now: Date): { design: EmailDesign; subject: string } | null {
      const k = kept.get(id);
      return k && k.tenantId === who.tenantId && k.userId === who.userId && now.getTime() - k.at <= limits.ms ? { design: k.design, subject: k.subject } : null;
    },
    size: () => ({ count: kept.size, bytes }),
  };
}
