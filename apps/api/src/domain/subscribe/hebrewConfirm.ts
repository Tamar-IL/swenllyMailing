/**
 * apps/api/src/domain/subscribe/hebrewConfirm.ts — the D6 matcher.
 *
 * The implementation lives in `lib/hebrew.ts` because the same normalization and the same closed
 * sets are needed by `domain/inbound/classify.ts` (unsubscribe intent on every address, D5) and
 * would otherwise be duplicated across a module boundary — and two copies of a consent matcher is
 * exactly how one of them quietly widens. Architecture §8 names this file, so it stays as the
 * documented entry point.
 */
export {
  AFFIRMATIVES, SUBSCRIBE_WORDS, UNSUBSCRIBE_WORDS,
  isAffirmative, normalizeReply, readReply, stripQuotedAndSignature,
  type ReplyReading,
} from '../../lib/hebrew.ts';
