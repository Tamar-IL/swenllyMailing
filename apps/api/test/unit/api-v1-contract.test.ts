/** What the documentation says about the public API is what the API is: routes, permissions, bodies, errors. */
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { V1_ERRORS } from '../../src/http/v1/errors.ts';
import { PAGE_MAX, SUBJECT_MAX, TEXT_MAX, V1_ROUTES } from '../../src/http/v1/routes.manifest.ts';
import { WEBHOOK_EVENTS } from '../../src/domain/webhooks/events.ts';
import { ADDS_PER_HOUR, REQUESTS_PER_MINUTE } from '../../src/domain/publicapi/limits.ts';
import { MAX_LIVE_KEYS } from '../../src/domain/apikeys/service.ts';
import { MAX_MEMBERSHIP_IDS } from '../../src/domain/groups/groupsPure.ts';
import { MAX_ATTEMPTS } from '../../src/domain/webhooks/deliver.ts';

type Op = { 'x-permission': string; parameters: { name: string; schema: { maximum?: number } }[]; requestBody?: { content: { 'application/json': { schema: { $ref: string } } } }; responses: Record<string, { description: string }> };
type Schema = { properties: Record<string, { enum?: string[]; maxLength?: number }>; additionalProperties?: boolean; description?: string };
const at = (p: string) => new URL(`../../../../docs/api/${p}`, import.meta.url);
const spec = JSON.parse(readFileSync(at('openapi-v1.json'), 'utf8')) as { paths: Record<string, Record<string, Op>>; components: { schemas: Record<string, Schema> } };
const guide = readFileSync(at('public-v1.md'), 'utf8');
const ops = Object.entries(spec.paths).flatMap(([path, byMethod]) => Object.entries(byMethod).map(([method, op]) => ({ key: `${method.toUpperCase()} /api/v1${path.replace(/\{(\w+)\}/g, ':$1')}`, op })));

describe('the public API and its documentation', () => {
  it('describe the same routes, each with its permission', () => {
    assert.deepEqual(ops.map((o) => `${o.key} ${o.op['x-permission']}`).sort(), V1_ROUTES.map((r) => `${r.method} ${r.url} ${r.scope}`).sort());
    const table = [...guide.matchAll(/^\| `((?:GET|POST|PATCH) \S+)` \| `(\w+)` \|$/gm)].map((m) => `${m[1]} ${m[2]}`);
    assert.deepEqual(table.sort(), V1_ROUTES.map((r) => `${r.method} ${r.url} ${r.scope}`).sort());
  });
  it('ship one document: the copy built into the guide is the file in docs/', () => {
    assert.equal(readFileSync(new URL('../../../web/src/lib/openapi-v1.json', import.meta.url), 'utf8'), readFileSync(at('openapi-v1.json'), 'utf8'));
  });
  it('take the same body', () => {
    for (const r of V1_ROUTES) {
      const op = ops.find((o) => o.key === `${r.method} ${r.url}`)!.op;
      const ref = op.requestBody?.content['application/json'].schema.$ref.split('/').at(-1);
      const schema = ref ? spec.components.schemas[ref]! : null;
      assert.deepEqual(Object.keys(schema?.properties ?? {}).sort(), [...(r.accepts ?? [])].sort(), r.url);
      if (schema) assert.equal(schema.additionalProperties, false);
    }
  });
  it('know the same errors, with the same status', () => {
    assert.deepEqual(spec.components.schemas['Error']!.properties['error']!.enum!.sort(), Object.keys(V1_ERRORS).sort());
    const table = Object.fromEntries([...guide.matchAll(/^\| `(\w+)` \| (\d{3}) \| (.+) \|$/gm)].map((m) => [m[1], [Number(m[2]), m[3]]]));
    assert.deepEqual(table, V1_ERRORS);
    const named = new Set<string>();
    for (const { key, op } of ops) for (const [status, r] of Object.entries(op.responses)) if (Number(status) >= 400) for (const code of r.description.split(', ')) {
      named.add(code); assert.equal(V1_ERRORS[code as keyof typeof V1_ERRORS]?.[0], Number(status), `${key} ${code}`);
    }
    assert.deepEqual([...named].sort(), Object.keys(V1_ERRORS).sort(), 'an error no route answers, or one no route admits to');
  });
  it('state the same limits and events', () => {
    const says = (text: string) => assert.ok(guide.includes(text), text);
    says(`${REQUESTS_PER_MINUTE} requests a minute`); says(`${ADDS_PER_HOUR} invitations an hour`); says(`up to ${MAX_LIVE_KEYS} at a time`); says(`${MAX_ATTEMPTS} attempts`); says(`\`limit\` is 1 to ${PAGE_MAX}`);
    for (const e of WEBHOOK_EVENTS) says(`| \`${e}\` |`);
    const m = spec.components.schemas['NewMailing']!.properties;
    assert.deepEqual([m['subject']!.maxLength, m['text']!.maxLength], [SUBJECT_MAX, TEXT_MAX]);
    assert.ok(spec.components.schemas['GroupPeopleChange']!.description!.includes(`Up to ${MAX_MEMBERSHIP_IDS} ids`));
  });
  it('promise nothing that sends, and nothing that measures readers', () => {
    for (const { key } of ops) assert.doesNotMatch(key, /send|schedule|approve|activate|resume/);
    for (const s of Object.values(spec.components.schemas)) for (const p of Object.keys(s.properties)) assert.doesNotMatch(p, /open|click/);
  });
});
