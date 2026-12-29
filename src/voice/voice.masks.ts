// The vault values masked before anything is spoken, read ahead (T-2345): a system keychain can take seconds to answer, and a reply must
// not wait for it. They stay in memory only and are never logged.

/** Values older than this are read anew, ahead of the next reply. */
export const MASKS_FRESH_MS = 60_000;
/** Values older than this are not used any more: the reply waits for the new ones. */
export const MASKS_KEEP_MS = 10 * 60_000;

export interface Masks {
  /** Reads them now unless they are fresh. Returns at once, never throws. */
  ahead(): void;
  /** The last ones read; waits only when there are none, or old ones. Rejects when they can't be read. */
  values(): Promise<readonly string[]>;
}

export function createMasks(read: () => Promise<readonly string[]>, now: () => number): Masks {
  let last: { at: number; values: readonly string[] } | null = null;
  let reading: Promise<readonly string[]> | null = null;
  const age = () => (last ? now() - last.at : Infinity);
  const refresh = () =>
    (reading ??= read()
      .then((values) => (last = { at: now(), values }).values)
      .finally(() => void (reading = null)));
  const ahead = () => {
    if (age() >= MASKS_FRESH_MS) refresh().catch(() => {}); // told where the values are asked for: `values` reads again then
  };
  return {
    ahead,
    async values() {
      if (age() >= MASKS_KEEP_MS) return refresh();
      ahead();
      return last!.values;
    },
  };
}
