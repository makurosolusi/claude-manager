/** Web Locks as the browser has them, one queue per name: `mode`, `ifAvailable`, `signal`, `steal` and `query`. */
export function fakeLocks() {
  type Entry = { name: string; mode: LockMode; fail: (e: unknown) => void; grant: () => void };
  let held: Entry[] = [];
  let queue: Entry[] = [];
  const names: string[] = [];
  const free = (e: Entry) => { const now = held.filter((h) => h.name === e.name); return !now.length || (e.mode === "shared" && now.every((h) => h.mode === "shared")); };
  const pump = () => {
    const stuck = new Set<string>();
    for (const e of [...queue]) {
      if (stuck.has(e.name) || !free(e)) { stuck.add(e.name); continue; }
      queue = queue.filter((q) => q !== e);
      e.grant();
    }
  };
  const request = ((name: string, ...rest: [LockOptions, (lock: Lock | null) => unknown]) => new Promise<unknown>((resolve, reject) => {
    const [o, fn] = rest;
    names.push(name);
    const e: Entry = {
      name, mode: o.mode ?? "exclusive", fail: reject,
      grant: () => {
        held.push(e);
        void Promise.resolve(fn({ name, mode: e.mode })).then(resolve, reject).finally(() => { if (held.includes(e)) { held = held.filter((h) => h !== e); pump(); } });
      },
    };
    if (o.steal) {
      for (const h of held.filter((x) => x.name === name)) h.fail(new DOMException("stolen", "AbortError"));
      held = held.filter((h) => h.name !== name);
      return e.grant();
    }
    if (free(e) && !queue.some((q) => q.name === name)) return e.grant();
    if (o.ifAvailable) return resolve(Promise.resolve(fn(null)));
    queue.push(e);
    o.signal?.addEventListener("abort", () => { if (queue.includes(e)) { queue = queue.filter((q) => q !== e); reject(o.signal!.reason); pump(); } });
  })) as unknown as LockManager["request"];
  const info = (all: Entry[]) => all.map(({ name, mode }) => ({ name, mode }));
  const query = async (): Promise<LockManagerSnapshot> => ({ held: info(held), pending: info(queue) });
  return { locks: { request, query }, names, held: () => held.length > 0 };
}
