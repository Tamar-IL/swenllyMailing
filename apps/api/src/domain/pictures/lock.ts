import type { Tx } from '../../db/pool.ts';

/**
 * One picture's lock, until the transaction ends: `shared` to place it, `exclusive` to remove it. A named lock and not a row lock,
 * because a row lock needs an UPDATE privilege and the assistant, which also places pictures, has no write privilege here at all.
 */
export async function lockPictures(tx: Tx, ids: readonly string[], mode: 'shared' | 'exclusive'): Promise<void> {
  for (const id of [...new Set(ids.map((x) => x.toLowerCase()))].sort()) {
    await tx.query(`SELECT pg_advisory_xact_lock${mode === 'shared' ? '_shared' : ''}(hashtextextended('swenlly.picture:' || $1::text, 0))`, [id]);
  }
}
