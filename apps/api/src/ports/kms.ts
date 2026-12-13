/**
 * apps/api/src/ports/kms.ts — the key-management seam (architecture §2.2), sixth in `ports/` and
 * the first that is not a provider of PRODUCT function: nothing here talks to Google or Zoho, and
 * nothing in `composition.ts`'s `PROVIDER_*` switches selects it — every deployment gets the local
 * adapter today (`PROVIDER_KMS=local`, the only implemented value), and a cloud KMS is a later,
 * additive adapter behind the identical interface (§2.2's own "later" note).
 *
 * `context` is AUTHENTICATED, not incidental: AWS/GCP KMS pass it as `EncryptionContext`, and the
 * local wrapper below folds it into the AES-GCM AAD. A caller that wraps a DEK under one context
 * and unwraps it under a different one gets a decrypt failure, not a wrong answer — this is what
 * makes `lib/envelope.ts`'s tenant/account binding a cryptographic fact rather than a WHERE-clause
 * convention (security review #12).
 */

export type SealedDek = {
  /** Which KEK sealed this DEK — 'local:v1', 'awskms:arn:…'. Stored per row (`storage_account_
   *  secrets.kek_id`) so a future KMS migration is a background re-wrap job, never a downtime
   *  event, and a read accepts any kek_id the composed port still understands. */
  kekId: string;
  wrapped: Buffer;
  /** The local wrapper's own GCM nonce; a KMS that carries its own nonce internally leaves this null. */
  nonce: Buffer | null;
};

export interface KeyManagementPort {
  readonly provider: 'local' | 'awskms' | 'gcpkms';
  wrapDek(dek: Buffer, context: Record<string, string>): Promise<SealedDek>;
  unwrapDek(sealed: SealedDek, context: Record<string, string>): Promise<Buffer>;
}
