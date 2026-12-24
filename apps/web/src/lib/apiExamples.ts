/** apps/web/src/lib/apiExamples.ts — the code in the guide for developers. Code is the same in every language, so it is not in the strings files. */
export const curl = (base: string, method: string, path: string, body?: unknown, extra: string[] = []): string => [
  `curl ${method === 'GET' ? '' : `-X ${method} `}"${base}${path}"`,
  '  -H "Authorization: Bearer $SWENLLY_KEY"',
  ...extra.map((h) => `  -H "${h}"`),
  ...(body === undefined ? [] : ['  -H "Content-Type: application/json"', `  -d '${JSON.stringify(body)}'`]),
].join(' \\\n');

const json = (v: unknown): string => JSON.stringify(v, null, 2);
export const NEW_PERSON = { email: 'ruth@example.com', name: 'Ruth', consent: { attest: true, basis: 'event_signup' } };
export const INVITED = json({ result: 'invited', email: 'ruth@example.com', status: 'pending' });
export const NEW_MAILING = { subject: 'New hours', text: 'We are open until 19:00.', audience: { kind: 'all' } };
export const PAGE = json({ data: ['...'], next_cursor: 'abc' });
export const ERROR = json({ error: 'left_the_list', message: 'This person left the list ...' });
export const EVENT = json({
  id: '3f0c...', type: 'subscriber.joined', occurred_at: '2026-06-02T09:00:00.000Z', test: false,
  data: { subscriber: { id: '91aa...', email: 'ruth@example.com', name: 'Ruth', status: 'active' } },
});
export const VERIFY = `const crypto = require('node:crypto');

// header: X-Swenlly-Signature, for example "t=1780390800,v1=5d41..."
function genuine(header, rawBody, secret) {
  const parts = header.split(',').map((p) => p.split('='));
  const t = parts.find(([k]) => k === 't')?.[1];
  if (!t || Math.abs(Date.now() / 1000 - Number(t)) > 300) return false;
  const mine = Buffer.from(
    crypto.createHmac('sha256', secret).update(\`\${t}.\${rawBody}\`).digest('hex'));
  return parts.some(([k, v]) => k === 'v1' && v.length === mine.length
    && crypto.timingSafeEqual(Buffer.from(v), mine));
}`;
