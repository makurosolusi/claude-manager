/** Releases a writer lock; calling it twice is harmless. */
export type Release = () => void;

/**
 * Per-session writer lock (PLAN/10 §6.3): every spawn, resume, restore and send for one session runs under it, so two
 * writers never touch one transcript. In-process only: the host is the single owner of its sessions.
 */
export class WriterLocks {
  private tails = new Map<string, Promise<void>>();

  /** Resolves with a release once every earlier holder of `sessionId` has released. FIFO. */
  async acquireWriter(sessionId: string): Promise<Release> {
    const prev = this.tails.get(sessionId) ?? Promise.resolve();
    let release!: Release;
    const mine = new Promise<void>((r) => (release = r));
    const tail = prev.then(() => mine);
    this.tails.set(sessionId, tail);
    await prev;
    let done = false;
    return () => {
      if (done) return;
      done = true;
      release();
      if (this.tails.get(sessionId) === tail) this.tails.delete(sessionId);
    };
  }

  /** Runs `fn` under the session's lock. */
  async withWriter<T>(sessionId: string, fn: () => T | Promise<T>): Promise<T> {
    const release = await this.acquireWriter(sessionId);
    try {
      return await fn();
    } finally {
      release();
    }
  }

  /** True while someone holds or waits for the lock. */
  isLocked(sessionId: string): boolean {
    return this.tails.has(sessionId);
  }
}
