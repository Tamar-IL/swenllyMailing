/**
 * apps/api/src/adapters/webhook-http/client.ts — the only code that connects to an address an owner typed.
 *
 * THE CHECK IS AT THE SOCKET. `lookup` below is what the socket itself uses to turn the name into an address, so the address
 * that is checked is the address that is dialled: there is no second look-up for a rebinding name to answer differently. If any
 * address of a name is not public, the name is refused whole. After the connection, and before the request is written, the
 * far end is read back from the socket and checked again, which also covers a literal address, where no look-up happens.
 *
 * Nothing is followed: a 3xx is a failure, because the place it names was never checked. No proxy, no shared agent, no
 * keep-alive, no reading of the body beyond a small cap that is thrown away.
 */
import { lookup as dnsLookup, type LookupAddress } from 'node:dns';
import { Agent, request as httpsRequest } from 'node:https';
import { isIP, type LookupFunction, type Socket } from 'node:net';
import { isPublicAddress, WEBHOOK_PORTS } from '../../lib/webAddress.ts';
import type { WebhookHttpError, WebhookHttpPort, WebhookHttpResult } from '../../ports/webhookHttp.ts';

export type Resolve = (host: string, done: (err: Error | null, addresses: LookupAddress[]) => void) => void;
export type WebhookHttpOptions = {
  /** Tests only: production uses the one rule in `lib/webAddress.ts`. */
  isAllowed?: (address: string) => boolean;
  ports?: readonly number[];
  timeoutMs?: number;
  /** Bytes of an answer we let arrive before hanging up. */
  maxResponseBytes?: number;
  resolve?: Resolve;
  /** Tests only: the certificate of the server on this machine. */
  ca?: string;
};

const systemResolve: Resolve = (host, done) => dnsLookup(host, { all: true, verbatim: true }, (err, list) => done(err, list ?? []));

class Refused extends Error { constructor(readonly reason: WebhookHttpError) { super(reason); } }

export function createWebhookHttp(options: WebhookHttpOptions = {}): WebhookHttpPort {
  const { isAllowed = isPublicAddress, ports = WEBHOOK_PORTS, timeoutMs = 8000, maxResponseBytes = 4096 } = options;
  const resolve = options.resolve ?? systemResolve;

  const guardedLookup: LookupFunction = (host, opts, done) => {
    resolve(host, (err, list) => {
      const fail = (reason: WebhookHttpError) => (done as (e: Error) => void)(new Refused(reason));
      if (err || list.length === 0) return fail('dns_failed');
      if (!list.every((a) => isAllowed(a.address))) return fail('address_not_allowed');
      if (opts.all) (done as unknown as (e: null, a: LookupAddress[]) => void)(null, list);
      else done(null, list[0]!.address, list[0]!.family);
    });
  };

  return {
    post: ({ url, headers, body }) => new Promise<WebhookHttpResult>((settle) => {
      const started = performance.now();
      let done = false;
      const finish = (status: number | null, error: WebhookHttpError | null) => {
        if (done) return;
        done = true;
        clearTimeout(timer);
        settle({ status, error, durationMs: Math.round(performance.now() - started) });
        req?.destroy();
        agent.destroy();
      };
      const agent = new Agent({ keepAlive: false, maxSockets: 1 });
      let req: ReturnType<typeof httpsRequest> | null = null;
      // One deadline for everything: the look-up, the connection, the handshake and the answer.
      const timer = setTimeout(() => finish(null, 'timeout'), timeoutMs);

      let u: URL;
      try { u = new URL(url); } catch { return finish(null, 'address_not_allowed'); }
      const host = u.hostname.replace(/^\[|\]$/g, '');
      const port = u.port === '' ? 443 : Number(u.port);
      if (u.protocol !== 'https:' || u.username !== '' || u.password !== '' || !ports.includes(port)) return finish(null, 'address_not_allowed');
      if (isIP(host) !== 0 && !isAllowed(host)) return finish(null, 'address_not_allowed');

      req = httpsRequest({
        agent, method: 'POST', host, port, path: `${u.pathname}${u.search}`, lookup: guardedLookup, maxHeaderSize: 16_384,
        ...(isIP(host) === 0 ? { servername: host } : {}), ...(options.ca ? { ca: options.ca } : {}),
        headers: { ...headers, host: u.host, 'content-length': String(Buffer.byteLength(body)), connection: 'close' },
      });
      req.on('socket', (socket: Socket) => {
        socket.once('connect', () => {
          if (!socket.remoteAddress || !isAllowed(socket.remoteAddress)) { finish(null, 'address_not_allowed'); socket.destroy(); }
        });
      });
      req.on('response', (res) => {
        const status = res.statusCode ?? 0;
        const verdict = (): void => finish(status, status >= 200 && status < 300 ? null : status >= 300 && status < 400 ? 'redirect' : 'http_error');
        let seen = 0;
        res.on('data', (chunk: Buffer) => { seen += chunk.length; if (seen > maxResponseBytes) verdict(); });
        res.on('end', verdict);
        res.on('error', verdict);
      });
      req.on('error', (err: NodeJS.ErrnoException) => {
        if (err instanceof Refused) return finish(null, err.reason);
        const code = err.code ?? '';
        finish(null, /CERT|TLS|SSL|SELF_SIGNED|UNABLE_TO|ALTNAME/.test(code) ? 'tls_failed' : 'connection_failed');
      });
      req.end(body);
    }),
  };
}
