/**
 * The client that calls an owner's address, against a real TLS server on this machine.
 *
 * The server IS a private address, so with the production rule nothing here may reach it, whatever a name resolves to. The
 * cases that must succeed allow 127.0.0.1 by hand.
 */
import { after, before, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { createServer, type Server } from 'node:https';
import type { IncomingMessage, ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import { createSocket, type Socket } from 'node:dgram';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createWebhookHttp, type Resolve } from '../../src/adapters/webhook-http/client.ts';
import { isPublicAddress } from '../../src/lib/webAddress.ts';

const to = (...ips: string[]): Resolve => (_h, done) => done(null, ips.map((address) => ({ address, family: address.includes(':') ? 6 : 4 })));

describe('webhook HTTP client', () => {
  let server: Server, port: number, ca: string, dir: string, hits: { headers: IncomingMessage['headers']; body: string; url: string }[] = [], connections = 0;
  let answer: (req: IncomingMessage, res: ServerResponse) => void = (_q, res) => { res.end('ok'); };
  before(async () => {
    dir = mkdtempSync(join(tmpdir(), 'hook-'));
    execFileSync('openssl', ['req', '-x509', '-newkey', 'ec', '-pkeyopt', 'ec_paramgen_curve:prime256v1', '-nodes', '-days', '2', '-subj', '/CN=hook.co.il', '-addext', 'subjectAltName=DNS:hook.co.il,IP:127.0.0.1',
      '-keyout', join(dir, 'k.pem'), '-out', join(dir, 'c.pem')], { stdio: 'ignore' });
    ca = readFileSync(join(dir, 'c.pem'), 'utf8');
    server = createServer({ key: readFileSync(join(dir, 'k.pem')), cert: ca }, (req, res) => {
      let body = ''; req.on('data', (c: Buffer) => { body += c.toString(); }); req.on('end', () => { hits.push({ headers: req.headers, body, url: req.url! }); answer(req, res); });
    });
    server.on('connection', () => { connections++; });
    await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
    port = (server.address() as AddressInfo).port;
  });
  after(() => { server.closeAllConnections(); server.close(); rmSync(dir, { recursive: true, force: true }); });

  const post = (o: Parameters<typeof createWebhookHttp>[0], url = `https://hook.co.il:${port}/in?x=1`) =>
    createWebhookHttp({ ports: [port], ca, timeoutMs: 1500, ...o }).post({ url, headers: { 'content-type': 'application/json', 'x-swenlly-signature': 's' }, body: '{"a":"א"}' });
  const reachable = { isAllowed: (ip: string) => ip === '127.0.0.1' || isPublicAddress(ip), resolve: to('127.0.0.1') };

  it('delivers the body and headers, to the address that was checked', async () => {
    const r = await post(reachable);
    assert.deepEqual([r.status, r.error], [200, null]);
    assert.deepEqual([hits[0]!.body, hits[0]!.headers['x-swenlly-signature'], hits[0]!.headers.host, hits[0]!.url], ['{"a":"א"}', 's', `hook.co.il:${port}`, '/in?x=1']);
  });

  it('refuses a name that leads to a private address, before any connection is made', async () => {
    const n = connections;
    for (const ips of [['127.0.0.1'], ['169.254.169.254'], ['10.0.0.5'], ['::1'], ['::ffff:127.0.0.1'], ['fd00::1'], ['8.8.8.8', '127.0.0.1']]) {
      assert.deepEqual([(await post({ resolve: to(...ips) })).error], ['address_not_allowed'], ips.join());
    }
    assert.equal(connections, n);
  });

  it('a name that changes its answer (rebinding) is judged by the answer that is dialled', async () => {
    const n = connections;
    let asked = 0;
    // Public for whoever looked first, this machine for the socket.
    const rebinding: Resolve = (h, done) => (asked++ === 0 ? to('8.8.8.8') : to('127.0.0.1'))(h, done);
    await new Promise<void>((ok) => rebinding('hook.co.il', (_e, a) => { assert.ok(isPublicAddress(a[0]!.address)); ok(); }));
    assert.equal((await post({ resolve: rebinding })).error, 'address_not_allowed');
    assert.equal(connections, n);
  });

  it('refuses a literal private address and a port that is not allowed, whatever was saved', async () => {
    const n = connections;
    assert.equal((await post({}, `https://127.0.0.1:${port}/`)).error, 'address_not_allowed');
    assert.equal((await post({ ports: [443] }, `https://8.8.8.8:${port}/`)).error, 'address_not_allowed');
    assert.equal((await post({}, `http://hook.co.il:${port}/`)).error, 'address_not_allowed');
    assert.equal(connections, n);
  });

  it('checks the far end of the socket too, should a look-up ever be skipped', async () => {
    // The look-up lets it through; the connected address does not.
    let calls = 0;
    const r = await post({ resolve: to('127.0.0.1'), isAllowed: () => ++calls === 1 });
    assert.deepEqual([r.error, calls], ['address_not_allowed', 2]);
    assert.equal(hits.filter((h) => h.url === '/in?x=1').length, 1, 'the request was not sent');
  });

  it('follows no redirect', async () => {
    const n = hits.length;
    answer = (_q, res) => { res.writeHead(302, { location: `https://127.0.0.1:${port}/other` }); res.end(); };
    assert.deepEqual([(await post(reachable)).error, hits.length], ['redirect', n + 1]);
  });

  it('says what went wrong, and keeps none of what the server said', async () => {
    answer = (_q, res) => { res.writeHead(500); res.end('secret detail'); };
    const r = await post(reachable);
    assert.deepEqual([r.status, r.error, Object.keys(r).sort()], [500, 'http_error', ['durationMs', 'error', 'status']]);
    assert.equal((await post({ ...reachable, resolve: (_h, done) => done(new Error('ENOTFOUND'), []) })).error, 'dns_failed');
    const { ca: _ca, ...noCa } = { ...reachable, ca: undefined };
    assert.equal((await createWebhookHttp({ ports: [port], ...noCa }).post({ url: `https://hook.co.il:${port}/`, headers: {}, body: '{}' })).error, 'tls_failed');
    assert.equal((await post(reachable, `https://other.co.il:${port}/`)).error, 'tls_failed', 'the certificate must be for the name');
  });

  it('gives up on a server that is slow, never ends, or never answers a look-up', async () => {
    answer = () => { /* silence */ };
    const at = performance.now();
    assert.equal((await post({ ...reachable, timeoutMs: 300 })).error, 'timeout');
    answer = (_q, res) => { res.writeHead(200); const i = setInterval(() => res.write('x'.repeat(1000)), 5); res.on('close', () => clearInterval(i)); };
    const big = await post({ ...reachable, maxResponseBytes: 3000 });
    assert.deepEqual([big.status, big.error], [200, null]);
    assert.equal((await post({ ...reachable, timeoutMs: 300, resolve: () => { /* never */ } })).error, 'timeout');
    // Two waits of 300 ms. Were our limit ignored, each would last the client's own 8 seconds.
    assert.ok(performance.now() - at < 8000);
  });

  describe('asks the name servers itself', () => {
    /** The smallest name server there is: the addresses given, nothing for the other family, or silence. */
    const serve = async (answer: { a?: number[]; aaaa?: 'none' | 'silent' } | 'silent'): Promise<{ at: string; asked: () => number; close: () => Promise<void> }> => {
      const s: Socket = createSocket('udp4'); let n = 0;
      s.on('message', (q, from) => {
        n++; if (answer === 'silent') return;
        let end = 12; while (q[end] !== 0) end += q[end]! + 1; end += 5;
        const v4 = q.readUInt16BE(end - 4) === 1; if (!v4 && answer.aaaa === 'silent') return;
        const a = v4 && answer.a ? Buffer.from([0xc0, 0x0c, 0, 1, 0, 1, 0, 0, 0, 1, 0, 4, ...answer.a]) : Buffer.alloc(0);
        const head = Buffer.from(q.subarray(0, 12)); head.writeUInt16BE(0x8180, 2); head.writeUInt16BE(1, 4); head.writeUInt16BE(a.length ? 1 : 0, 6); head.writeUInt32BE(0, 8);
        s.send(Buffer.concat([head, q.subarray(12, end), a]), from.port, from.address);
      });
      await new Promise<void>((r) => s.bind(0, '127.0.0.1', r));
      return { at: `127.0.0.1:${s.address().port}`, asked: () => n, close: () => new Promise((r) => s.close(() => r())) };
    };
    const via = async (answer: Parameters<typeof serve>[0], o: Parameters<typeof createWebhookHttp>[0] = {}) => {
      const s = await serve(answer), began = Date.now();
      try { const r = await post({ dnsServers: [s.at], dnsTimeoutMs: 200, timeoutMs: 5000, ...o }); return { error: r.error, status: r.status, ms: Date.now() - began, asked: s.asked() }; } finally { await s.close(); }
    };
    it('one that never answers costs its own time limit and nothing more', async () => {
      const r = await via('silent');
      assert.equal(r.error, 'dns_failed'); assert.ok(r.asked >= 1 && r.ms < 2500, JSON.stringify(r));
    });
    it('a private answer is refused, whichever family it comes in', async () => {
      const n = connections;
      assert.equal((await via({ a: [127, 0, 0, 1] })).error, 'address_not_allowed');
      assert.equal((await via({ a: [10, 0, 0, 5] })).error, 'address_not_allowed');
      assert.equal(connections, n);
    });
    it('an answer for one family is enough, and no address at all is a failure of the name', async () => {
      answer = (_q, res) => { res.end('ok'); };
      const isAllowed = reachable.isAllowed;
      assert.deepEqual([(await via({ a: [127, 0, 0, 1], aaaa: 'none' }, { isAllowed })).status, (await via({ a: [127, 0, 0, 1], aaaa: 'silent' }, { isAllowed })).status], [200, 200]);
      assert.equal((await via({ aaaa: 'none' })).error, 'dns_failed');
    });
  });
});
