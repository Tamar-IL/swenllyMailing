/** Waits for a state, looking again every few milliseconds. The limit is only how long until we say, by name, that it did not come. */
export async function until(state: () => boolean | Promise<boolean>, what: string, limitMs = 30_000): Promise<void> {
  for (const end = Date.now() + limitMs; !(await state());) {
    if (Date.now() > end) throw new Error(`did not happen in ${limitMs} ms: ${what}`);
    await new Promise((r) => setTimeout(r, 5));
  }
}
