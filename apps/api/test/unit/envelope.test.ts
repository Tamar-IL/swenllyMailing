/**
 * apps/api/test/unit/envelope.test.ts — architecture §2.2, D1's own test list: "round-trip;
 * tamper-a-byte fails; wrong AAD fails; wrong tenant fails; a missing/short TOKEN_KEK refuses to
 * boot" (the last one lives in `config.test.ts`, alongside every other fail-fast case).
 */
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { createLocalKms, LOCAL_KEK_ID } from '../../src/adapters/kms-local/keyWrap.ts';
import { openSecret, sealSecret, envelopeAad } from '../../src/lib/envelope.ts';

const KEK = randomBytes(32).toString('base64');
const ctx = { tenantId: 'tenant-a', storageAccountId: 'account-1', purpose: 'google_refresh_token' };

describe('lib/envelope + adapters/kms-local (architecture §2.2, security review #12)', () => {
  it('round-trips a secret through seal/open', async () => {
    const kms = createLocalKms(KEK);
    const sealed = await sealSecret(kms, ctx, 'sentinel-refresh-token-value');
    assert.equal(sealed.kekId, LOCAL_KEK_ID);
    assert.equal(sealed.aad, envelopeAad(ctx.tenantId, ctx.storageAccountId, ctx.purpose));
    const opened = await openSecret(kms, ctx, sealed);
    assert.equal(opened, 'sentinel-refresh-token-value');
  });

  it('two seals of the same plaintext produce DIFFERENT ciphertext and DIFFERENT wrapped DEKs (fresh DEK per write)', async () => {
    const kms = createLocalKms(KEK);
    const a = await sealSecret(kms, ctx, 'same-token');
    const b = await sealSecret(kms, ctx, 'same-token');
    assert.notDeepEqual(a.ciphertext, b.ciphertext);
    assert.notDeepEqual(a.wrappedDek, b.wrappedDek);
  });

  it('a tampered ciphertext byte fails to decrypt', async () => {
    const kms = createLocalKms(KEK);
    const sealed = await sealSecret(kms, ctx, 'sentinel-refresh-token-value');
    const tampered = { ...sealed, ciphertext: Buffer.from(sealed.ciphertext) };
    tampered.ciphertext[0] = tampered.ciphertext[0]! ^ 0xff;
    await assert.rejects(() => openSecret(kms, ctx, tampered));
  });

  it('a tampered wrapped DEK byte fails to unwrap', async () => {
    const kms = createLocalKms(KEK);
    const sealed = await sealSecret(kms, ctx, 'sentinel-refresh-token-value');
    const tampered = { ...sealed, wrappedDek: Buffer.from(sealed.wrappedDek) };
    tampered.wrappedDek[0] = tampered.wrappedDek[0]! ^ 0xff;
    await assert.rejects(() => openSecret(kms, ctx, tampered));
  });

  it('opening under the WRONG tenant fails (AAD mismatch, security review #12/security review test 4)', async () => {
    const kms = createLocalKms(KEK);
    const sealed = await sealSecret(kms, ctx, 'sentinel-refresh-token-value');
    await assert.rejects(() => openSecret(kms, { ...ctx, tenantId: 'tenant-b' }, sealed));
  });

  it('opening under the WRONG storage account fails', async () => {
    const kms = createLocalKms(KEK);
    const sealed = await sealSecret(kms, ctx, 'sentinel-refresh-token-value');
    await assert.rejects(() => openSecret(kms, { ...ctx, storageAccountId: 'account-2' }, sealed));
  });

  it('a row whose recorded aad was hand-edited to LOOK like a match is still refused by the KMS AAD check', async () => {
    // The AAD-string pre-check in openSecret would not catch a forged `aad` column that happens
    // to equal the expected string but was sealed by wrapDek under a DIFFERENT context — this
    // proves the cryptographic check underneath is what actually holds, not just the string
    // comparison layered on top of it.
    const kms = createLocalKms(KEK);
    const sealedForB = await sealSecret(kms, { ...ctx, tenantId: 'tenant-b' }, 'sentinel-refresh-token-value');
    const relocated = { ...sealedForB, aad: envelopeAad(ctx.tenantId, ctx.storageAccountId, ctx.purpose) };
    await assert.rejects(() => openSecret(kms, ctx, relocated));
  });

  it('createLocalKms refuses a KEK that is not exactly 32 bytes', () => {
    assert.throws(() => createLocalKms(randomBytes(16).toString('base64')));
    assert.throws(() => createLocalKms(randomBytes(48).toString('base64')));
  });

  it('unwrapDek refuses an unknown kek_id rather than guessing', async () => {
    const kms = createLocalKms(KEK);
    const sealed = await sealSecret(kms, ctx, 'x');
    await assert.rejects(() => kms.unwrapDek(
      { kekId: 'awskms:not-this-one', wrapped: sealed.wrappedDek, nonce: sealed.dekWrapNonce },
      { tenantId: ctx.tenantId, storageAccountId: ctx.storageAccountId, purpose: ctx.purpose },
    ));
  });
});
