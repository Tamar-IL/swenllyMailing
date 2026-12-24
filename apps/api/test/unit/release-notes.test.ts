/** db/release-notes.txt: every migration says whether the release before it can keep running (scripts/deploy/release.sh acts on it). */
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseReleaseNotes, releaseNoteOf } from '../../../../scripts/lib/releaseNotes.ts';

const db = resolve(dirname(fileURLToPath(import.meta.url)), '../../../../db');
const files = readdirSync(join(db, 'migrations')).filter((f) => f.endsWith('.sql')).sort();
const sql = (f: string): string => readFileSync(join(db, 'migrations', f), 'utf8');

describe('release notes of migrations', () => {
  it('every migration from 0351 on has an answer, and one that takes something away is never "compatible"', () => {
    const notes = parseReleaseNotes(readFileSync(join(db, 'release-notes.txt'), 'utf8'), files);
    for (const f of files.filter((x) => x >= '0351')) {
      const note = releaseNoteOf(f, sql(f), notes);
      assert.ok(note !== null, `${f}: add a line to db/release-notes.txt, or "-- release: stop-first" / "-- release: compatible" to the file (docs/design/26 section 8)`);
      if (/\b(DROP\s+(COLUMN|TABLE|TYPE)|RENAME\s+(COLUMN|TO|VALUE))\b/i.test(sql(f).replace(/--.*$/gm, ''))) assert.equal(note, 'stop-first', `${f} removes or renames something the running release may use`);
    }
    for (const f of ['0351_email_design.sql', '0355_step_since.sql', '0386_automation_flows.sql']) assert.equal(notes.get(f), 'stop-first');
  });

  it('reads the list and the line in the file; the stricter of the two wins; anything unreadable is an error', () => {
    const at = parseReleaseNotes('# words\n\nstop-first a.sql why\ncompatible b.sql why not\n', ['a.sql', 'b.sql', 'c.sql']);
    assert.equal(releaseNoteOf('a.sql', '-- release: compatible\nSELECT 1;', at), 'stop-first'); assert.equal(releaseNoteOf('b.sql', '-- release: stop-first\n', at), 'stop-first');
    assert.equal(releaseNoteOf('b.sql', 'SELECT 1;', at), 'compatible'); assert.equal(releaseNoteOf('c.sql', 'SELECT 1; -- release: stop-first', at), null);
    assert.throws(() => releaseNoteOf('c.sql', '-- release: stopfirst\n', at), /neither/);
    for (const bad of ['stop a.sql x', 'stop-first', 'stop-first z.sql x', 'stop-first a.sql', 'stop-first a.sql x\ncompatible a.sql y']) assert.throws(() => parseReleaseNotes(bad, ['a.sql']), bad);
  });
});
