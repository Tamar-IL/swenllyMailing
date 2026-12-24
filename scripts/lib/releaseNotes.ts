/**
 * scripts/lib/releaseNotes.ts — which migrations need the old release stopped before they run (db/release-notes.txt says why).
 * Pure: `scripts/migrate.ts --pending-stop-first` and the unit test both use it.
 */
export type ReleaseNote = 'stop-first' | 'compatible';

const IN_FILE = /^-- release: *(.*?) *$/gm;
const isNote = (v: string | undefined): v is ReleaseNote => v === 'stop-first' || v === 'compatible';

/** The answers in db/release-notes.txt, by file name. A line that cannot be read is an error, never "compatible". */
export function parseReleaseNotes(text: string, files: readonly string[]): Map<string, ReleaseNote> {
  const out = new Map<string, ReleaseNote>();
  for (const raw of text.split('\n')) {
    const line = raw.trim();
    if (line === '' || line.startsWith('#')) continue;
    const [note, file, ...why] = line.split(/\s+/);
    if (!isNote(note) || !file) throw new Error(`release-notes.txt: cannot read "${line}"`);
    if (!files.includes(file)) throw new Error(`release-notes.txt names ${file}, which is not in db/migrations`);
    if (out.has(file)) throw new Error(`release-notes.txt names ${file} twice`);
    if (why.length === 0) throw new Error(`release-notes.txt: ${file} has no reason`);
    out.set(file, note);
  }
  return out;
}

/** What one migration says, in the list or in its own text. Either place saying "stop-first" wins. `null` = no answer. */
export function releaseNoteOf(file: string, sql: string, notes: ReadonlyMap<string, ReleaseNote>): ReleaseNote | null {
  const own = [...sql.matchAll(IN_FILE)].map((m) => m[1]);
  for (const x of own) if (!isNote(x)) throw new Error(`${file}: "-- release: ${x}" is neither stop-first nor compatible`);
  const all = [notes.get(file), ...own];
  return all.includes('stop-first') ? 'stop-first' : all.includes('compatible') ? 'compatible' : null;
}
