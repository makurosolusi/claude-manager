// The vault values masked before anything is spoken, read ahead (T-2345): a system keychain can take seconds to answer, and a reply must
// not wait for it. They stay in memory only and are never logged.

/** Values older than this are read anew, ahead of the next reply. */
export const MASKS_FRESH_MS = 60_000;
/** Values older than this are not used any more: the reply waits for the new ones. */
export const MASKS_KEEP_MS = 10 * 60_000;

export interface Masks {
  /** Reads them now unless they are fresh. Returns at once, never throws. */
  ahead(): void;
  /** The last ones read; waits when there are none, when they are old and when a secret was saved or removed since. Rejects when they can't
   *  be read and never were. */
  values(): Promise<readonly string[]>;
}
export interface MasksDeps {
  /** Every saved name with its value, null when it could not be read now. */
  read: () => Promise<ReadonlyMap<string, string | null>>;
  /** Changes when a secret is saved or removed; cheap, asked at every reply. */
  signature: () => string;
  now: () => number;
  log: (line: string) => void;
}

export function createMasks(d: MasksDeps): Masks {
  let last: { at: number; sig: string; values: ReadonlyMap<string, string> } | null = null;
  let reading: { sig: string; done: Promise<readonly string[]> } | null = null;
  let reads = 0;
  const told = new Set<string>();
  /** One line of each kind per run of the host. */
  const tell = (kind: "again" | "never", line: string) => void (told.has(kind) || (told.add(kind), d.log(`voice replies: ${line}`)));

  async function read(sig: string, id: number): Promise<readonly string[]> {
    let found: ReadonlyMap<string, string | null>;
    try {
      found = await d.read();
    } catch (err) {
      if (!last) throw err;
      tell("again", "the saved secrets could not be read again, so the ones known before are masked");
      return [...last.values.values()];
    }
    if (id !== reads) return values(); // a secret was saved meanwhile: this list may lack it
    const kept = new Map<string, string>();
    for (const [name, value] of found) {
      const v = value ?? last?.values.get(name); // a slow answer does not unmask what was known
      if (v) kept.set(name, v);
    }
    last = { at: d.now(), sig, values: kept };
    const lost = found.size - kept.size;
    if (lost) tell("never", `${lost} saved secrets could not be read, so only known key patterns are masked`);
    return [...kept.values()];
  }
  function refresh(sig: string): Promise<readonly string[]> {
    if (reading?.sig === sig) return reading.done;
    const id = ++reads;
    const done = read(sig, id).finally(() => {
      if (id === reads) reading = null;
    });
    reading = { sig, done };
    return done;
  }
  /** Older than `ms`, or a secret was saved or removed since. */
  const stale = (sig: string, ms: number) => !last || last.sig !== sig || d.now() - last.at >= ms;
  function ahead(sig = d.signature()): void {
    if (stale(sig, MASKS_FRESH_MS)) refresh(sig).catch(() => {}); // told where the values are asked for: `values` reads again then
  }
  async function values(): Promise<readonly string[]> {
    const sig = d.signature();
    if (!last || stale(sig, MASKS_KEEP_MS)) return refresh(sig);
    ahead(sig);
    return [...last.values.values()];
  }
  return { ahead: () => ahead(), values };
}
