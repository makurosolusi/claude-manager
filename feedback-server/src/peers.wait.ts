// Long-poll waiters of the peer relay: an inbox call with nothing to return parks here until a message is queued for that
// device, the wait ends, or the client hangs up. In memory only: after a restart clients simply poll again.

export function createWaiters() {
  const parked = new Map<string, Set<() => void>>();
  return {
    /** Resolves when `wake(device)` is called, after `ms`, or when `signal` aborts; whichever comes first. */
    wait(device: string, ms: number, signal?: AbortSignal): Promise<void> {
      return new Promise((resolve) => {
        const set = parked.get(device) ?? new Set<() => void>();
        parked.set(device, set);
        const done = () => {
          clearTimeout(timer);
          signal?.removeEventListener("abort", done);
          set.delete(done);
          if (set.size === 0 && parked.get(device) === set) parked.delete(device);
          resolve();
        };
        const timer = setTimeout(done, ms);
        set.add(done);
        if (signal?.aborted) done();
        else signal?.addEventListener("abort", done, { once: true });
      });
    },
    /** Parked calls of one device, and of all devices. */
    count: (device: string): number => parked.get(device)?.size ?? 0,
    total: (): number => { let n = 0; for (const s of parked.values()) n += s.size; return n; },
    /** Wakes every inbox call parked for `device`. */
    wake(device: string): void {
      for (const done of [...(parked.get(device) ?? [])]) done();
    },
    /** Devices with a parked call (for tests). */
    size: () => parked.size,
  };
}
export type Waiters = ReturnType<typeof createWaiters>;
