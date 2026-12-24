/** The dashboard's own page may be kept and asked about again; a page that said "do not keep me" is not overruled by it. */
import { after, it } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import Fastify from 'fastify';
import { registerWebapp } from '../../src/http/routes/webapp.ts';

const root = mkdtempSync(join(tmpdir(), 'webapp-'));
writeFileSync(join(root, 'index.html'), '<!doctype html><title>x</title>');
after(() => rmSync(root, { recursive: true, force: true }));

it('index.html is revalidated; a public form keeps its no-store', async () => {
  const app = Fastify();
  app.get('/f/x', (_q, reply) => reply.header('content-type', 'text/html; charset=utf-8').header('cache-control', 'no-store').send('<p>x</p>'));
  assert.equal(await registerWebapp(app as never, { root, logger: { info() {}, warn() {}, error() {}, debug() {} } as never }), true);
  assert.equal((await app.inject('/')).headers['cache-control'], 'no-cache');
  assert.equal((await app.inject('/f/x')).headers['cache-control'], 'no-store');
  await app.close();
});
