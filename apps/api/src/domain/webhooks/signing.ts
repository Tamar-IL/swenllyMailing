/**
 * apps/api/src/domain/webhooks/signing.ts — how the receiver knows it is us, and that it is now.
 *
 * `x-swenlly-signature: t=<unix seconds>,v1=<hex>` where v1 = HMAC-SHA256(secret, `<t>.<body>`). The time is inside the signed
 * text, so an old message cannot be replayed with a new time. For a day after a rotation there are two v1 values, one per secret.
 */
import { createHmac, randomBytes } from 'node:crypto';

export const mintWebhookSecret = (): string => `whsec_${randomBytes(32).toString('base64url')}`;

export function signatureHeader(secrets: readonly string[], body: string, at: Date): string {
  const t = Math.floor(at.getTime() / 1000);
  return [`t=${t}`, ...secrets.map((s) => `v1=${createHmac('sha256', s).update(`${t}.${body}`, 'utf8').digest('hex')}`)].join(',');
}
