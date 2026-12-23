/**
 * apps/api/test/helpers/signedMail.ts — really signed emails, an in-memory DNS to check them
 * against, and the form Mailgun posts to a route URL ending in `mime`. No network.
 */
import { generateKeyPairSync } from 'node:crypto';
import { dkimSign } from 'mailauth/lib/dkim/sign';
import type { DKIMSignatureData, DNSResolver } from 'mailauth';
import { signMailgun } from '../../src/adapters/mailgun/inbound.ts';
import type { RawRequest } from '../../src/ports/types.ts';

const { privateKey, publicKey } = generateKeyPairSync('rsa', {
  modulusLength: 2048,
  privateKeyEncoding: { type: 'pkcs8', format: 'pem' },
  publicKeyEncoding: { type: 'spki', format: 'der' },
});
const KEY = `v=DKIM1; k=rsa; p=${publicKey.toString('base64')}`;

/** shop.co.il and attacker.example both sign properly; each only controls its own DNS. */
export const ZONE: Record<string, string> = {
  's1._domainkey.shop.co.il': KEY,
  '_dmarc.shop.co.il': 'v=DMARC1; p=none',
  's1._domainkey.attacker.example': KEY,
  '_dmarc.attacker.example': 'v=DMARC1; p=none',
  's1._domainkey.nopolicy.co.il': KEY,
  's1._domainkey.testing.co.il': `${KEY}; t=y`,
  '_dmarc.testing.co.il': 'v=DMARC1; p=none',
};

export const fakeDns = (zone: Record<string, string> = ZONE): DNSResolver => async (name, type) => {
  const value = type === 'TXT' ? zone[name.toLowerCase().replace(/\.$/, '')] : undefined;
  if (value === undefined) throw Object.assign(new Error(`ENOTFOUND ${name}`), { code: 'ENOTFOUND' });
  return [[value]];
};

export type MailSpec = {
  from?: string; to: string; subject?: string; body?: string; type?: string;
  /** Complete header lines put ABOVE the signed message, the way an attacker prepends them. */
  prepend?: string[];
  signAs?: string | null;
  signed?: string[];
  signature?: Partial<DKIMSignatureData>;
};

let sequence = 0;

export async function signedMail(spec: MailSpec): Promise<Buffer> {
  const message = Buffer.from([
    `From: ${spec.from ?? 'Dana <dana@shop.co.il>'}`,
    `To: ${spec.to}`,
    `Subject: ${spec.subject ?? 'join'}`,
    'Date: Wed, 23 Dec 2026 10:00:00 +0000',
    `Message-ID: <m${++sequence}@shop.co.il>`,
    'MIME-Version: 1.0',
    `Content-Type: ${spec.type ?? 'text/plain'}; charset=utf-8`,
    'Content-Transfer-Encoding: 8bit',
    '', spec.body ?? 'הצטרפות', '',
  ].join('\r\n'), 'utf8');

  let signature = '';
  if (spec.signAs !== null) {
    const { signatures, errors } = await dkimSign(message, {
      canonicalization: 'relaxed/relaxed',
      headerList: spec.signed ?? ['from', 'to', 'subject', 'date', 'message-id'],
      signatureData: [{ signingDomain: spec.signAs ?? 'shop.co.il', selector: 's1', privateKey, ...spec.signature }],
    });
    if (errors.length > 0) throw new Error(`could not sign: ${JSON.stringify(errors)}`);
    signature = signatures;
  }
  const top = (spec.prepend ?? []).map((line) => `${line}\r\n`).join('');
  return Buffer.concat([Buffer.from(top + signature, 'utf8'), message]);
}

/** Percent-encodes BYTES, so an 8bit body survives exactly as the provider would send it. */
const encodeBytes = (b: Buffer): string =>
  [...b].map((c) => (/[A-Za-z0-9]/.test(String.fromCharCode(c)) ? String.fromCharCode(c)
    : `%${c.toString(16).padStart(2, '0')}`)).join('');

export function mimeWebhook(opts: {
  mime: Buffer | null; recipient: string; signingKey: string; nowMs?: number; from?: string;
  extra?: Record<string, string>;
}): RawRequest {
  const timestamp = String(Math.floor((opts.nowMs ?? Date.now()) / 1000));
  const token = `tok-${++sequence}-${Math.random()}`;
  const fields: Record<string, string> = {
    recipient: opts.recipient, sender: opts.from ?? 'dana@shop.co.il', from: opts.from ?? 'dana@shop.co.il',
    subject: 'join', timestamp, token, signature: signMailgun(opts.signingKey, timestamp, token),
    ...opts.extra,
  };
  const parts = Object.entries(fields).map(([k, v]) => `${encodeURIComponent(k)}=${encodeURIComponent(v)}`);
  if (opts.mime) parts.push(`body-mime=${encodeBytes(opts.mime)}`);
  const contentType = 'application/x-www-form-urlencoded';
  return { headers: { 'content-type': contentType }, rawBody: Buffer.from(parts.join('&')), contentType };
}
