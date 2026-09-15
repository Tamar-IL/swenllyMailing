/**
 * apps/api/src/lib/pkce.ts — PKCE derivation (architecture §1.5), shared by the domain layer
 * (`domain/integrations/driveConnect.ts`, which derives the verifier to hand to the authorize
 * call and again to complete the exchange) and the adapter (`adapters/gdrive/oauthClient.ts`,
 * which only ever computes the challenge from a verifier it was given). Pure, no I/O — belongs in
 * `lib/` rather than either layer so both can import it without crossing
 * `test/arch/imports.test.ts`'s domain/adapter boundary.
 *
 * `code_verifier = base64url(HMAC-SHA256(secret, 'pkce:v1:' + state))` — mirrors `cookies.ts`'s
 * `csrfTokenFor` (a derived token with a domain-separation prefix): no second short-lived secret
 * at rest, at the cost that rotating the secret invalidates any in-flight (10-minute-window)
 * connect flow, which architecture §10 accepts explicitly.
 */
import { createHash, createHmac } from 'node:crypto';

export function derivePkceVerifier(secret: string, state: string): string {
  return createHmac('sha256', secret).update(`pkce:v1:${state}`).digest('base64url');
}

export function pkceChallengeFor(verifier: string): string {
  return createHash('sha256').update(verifier).digest('base64url');
}
