/**
 * apps/api/src/http/reviewGuard.ts — the HTTP half of review-bound owner commits (doc 20 section 4.1).
 *
 * A manifest route marked `review: 'digest'` must read the digest the owner's screen echoed with
 * `requireDigest()` (a missing or malformed value is `400 digest_required`, never "no digest, no
 * check"), and the domain function it calls recomputes the digest inside the committing
 * transaction after taking the row lock and refuses a mismatch (`409`). `test/arch/review.test.ts`
 * fails the build when a `digest` route's handler does not call `requireDigest`.
 */
import { DIGEST_SHAPE } from '../lib/reviewDigest.ts';
import { HttpError } from './kernel.ts';

export function requireDigest(body: Record<string, unknown>, field = 'contentDigest'): string {
  const v = body[field];
  if (typeof v !== 'string' || !DIGEST_SHAPE.test(v)) {
    throw new HttpError(400, 'digest_required', `${field} (the digest of what the screen rendered) is required`);
  }
  return v;
}

/** The stale-screen answer. Nothing was committed. */
export const contentChanged = (code: 'content_changed' | 'review_changed' = 'content_changed'): HttpError =>
  new HttpError(409, code, code);
