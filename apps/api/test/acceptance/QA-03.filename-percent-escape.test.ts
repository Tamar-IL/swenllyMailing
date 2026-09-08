/**
 * QA-03 — a Hebrew file name containing a `"` (גרשיים, used constantly in Hebrew for
 * abbreviations like "תשפ"ז" and business suffixes like 'בע"מ') is corrupted by the upload
 * pipeline.
 *
 * Every browser's `multipart/form-data` serializer (the WHATWG "multipart/form-data encoding
 * algorithm" that Chrome, Firefox and Node's own `fetch`/`FormData` all implement) percent-
 * escapes `"`, CR and LF inside the `filename="..."` value of the `Content-Disposition` header —
 * this is not a quirk of any one client, it is the spec every real browser follows. So a file
 * literally named `תשפ"ז.pdf` arrives on the wire as:
 *
 *   Content-Disposition: form-data; name="file"; filename="תשפ%22ז.pdf"
 *
 * `apps/api/src/lib/multipart.ts`'s `parsePartHeaders` extracts the quoted string with a bare
 * regex and never percent-decodes it, so the ESCAPED text — literally containing `%22` — is
 * stored as the file's real name and then propagates uncorrected to every downstream surface:
 * the files list, the two-button block pasted into a broadcast (so RECIPIENTS see the corrupted
 * name), the file detail screen, and any feed sentence naming the file (AC-D1's legibility
 * promise, and the "Hebrew/RTL through the whole pipeline" requirement).
 *
 * `test/helpers/files.ts` calls `uploadFile` directly with a plain JS string name, so it never
 * exercises the real multipart parser at all — this is why the corruption was invisible to the
 * existing suite. This test drives the REAL `POST /api/files` route with a hand-built multipart
 * body in the exact wire format a real browser produces (verified against Node's own
 * spec-compliant `fetch`/`FormData` implementation).
 */
import { after, before, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { clusterIsUp } from '../helpers/db.ts';
import { createTenant, createTestApp, type TestApp, type TestTenant } from '../helpers/app.ts';
import { api, signIn, type Session } from '../helpers/dashboard.ts';

describe('QA-03: a gershayim (") in an uploaded Hebrew file name must survive the upload', () => {
  let t: TestApp; let shop: TestTenant; let session: Session;

  before(async () => {
    assert.ok(clusterIsUp(), 'the PostgreSQL cluster must be running: bash scripts/db-up.sh');
    t = await createTestApp({ label: 'qa03' });
    shop = await createTenant(t.db, 'shop');
    session = await signIn(t, shop);
  });
  after(async () => { await t?.drop(); });

  it('a real-browser-shaped multipart body with a percent-escaped quote round-trips the real name', async () => {
    const ORIGINAL_NAME = 'תשפ"ז — קטלוג.pdf';
    // Exactly what Node's own `fetch`/`FormData` (and every real browser) puts on the wire for
    // this file name — verified independently against the WHATWG multipart/form-data algorithm.
    const WIRE_NAME = 'תשפ%22ז — קטלוג.pdf';
    const boundary = 'qa03boundary';
    const body = Buffer.from(
      `--${boundary}\r\n` +
      `Content-Disposition: form-data; name="file"; filename="${WIRE_NAME}"\r\n` +
      `Content-Type: application/pdf\r\n\r\n` +
      `qa test bytes\r\n` +
      `--${boundary}--\r\n`,
      'utf8',
    );

    const res = await t.app.http.inject({
      method: 'POST', url: '/api/files',
      headers: {
        cookie: session.cookie,
        'x-swenlly-csrf': session.csrfToken,
        'content-type': `multipart/form-data; boundary=${boundary}`,
      },
      payload: body,
    });
    assert.equal(res.statusCode, 200, res.body);
    const parsed = JSON.parse(res.body) as { file: { name: string } };

    assert.equal(parsed.file.name, ORIGINAL_NAME,
      `BUG: the stored file name is "${parsed.file.name}" — the literal percent-escaped wire ` +
      `text a real browser sends, not the real file name "${ORIGINAL_NAME}". ` +
      `lib/multipart.ts's parsePartHeaders must percent-decode (at minimum %22, %0D, %0A per ` +
      `the WHATWG multipart/form-data spec) before using the filename.`);
  });
});
