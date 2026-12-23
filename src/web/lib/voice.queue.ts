// The order spoken reply clips play in (docs/plans/streamed-voice-replies-t802.md, part C). The host sends one clip per sentence chunk,
// tagged with the reply's `turn` and its `seq`, then a closing `end` frame (no audio). Clips of a turn come out in seq order; a newer turn
// (of any manager: one voice speaks at a time, T-841) drops what is left of the older one, and an older clip already taken (fetched ahead)
// but not played yet is `stale`; a missing seq (a failed chunk) is skipped after SEQ_WAIT_MS, or at once when the end frame says nothing
// more is coming. Clips without a turn (notices, an older host) play in arrival order. Pure: the caller gives the time.

export interface QueuedClip { id: string; managerId?: string; turn?: string; seq?: number; end?: boolean }

/** How long a gap in a turn's seqs is held before the clips after it play. */
export const SEQ_WAIT_MS = 3000;
/** Retired turns remembered, so a late frame of one is dropped. */
const GONE_MAX = 32;
/** Taken clips remembered with their turn (a player holds one fetched ahead). */
const TAKEN_MAX = 4;

interface Lane { turn: string; next: number; held: Map<number, string>; endSeq: number | null; gapAt: number | null }

export class ClipQueue {
  private readonly plain: string[] = [];
  private readonly lanes = new Map<string, Lane>(); // by managerId ("" = none named)
  private readonly gone: string[] = [];
  private readonly taken = new Map<string, string>(); // clip id -> its turn
  private newest: string | null = null; // the latest turn started

  /** Adds a clip or an end frame; false when it was dropped (a stale turn or a malformed frame). */
  push(c: QueuedClip, now: number): boolean {
    if (c.turn === undefined || typeof c.seq !== "number") {
      if (c.end) return false;
      this.plain.push(c.id);
      return true;
    }
    if (this.gone.includes(c.turn)) return false;
    const key = c.managerId ?? "";
    let lane = this.lanes.get(key);
    if (lane?.turn !== c.turn) {
      if (lane) this.retire(lane.turn);
      // The end of a turn never heard (cancelled before its first clip) only retires it: it says nothing about the reply being waited for.
      if (c.end) { this.retire(c.turn); this.lanes.delete(key); return false; }
      for (const other of this.lanes.values()) this.retire(other.turn); // another manager's older turn stops too
      this.lanes.clear();
      lane = { turn: c.turn, next: 0, held: new Map(), endSeq: null, gapAt: null };
      this.lanes.set(key, lane);
      this.newest = c.turn;
    }
    if (c.end) lane.endSeq = c.seq;
    else if (c.seq >= lane.next) lane.held.set(c.seq, c.id);
    else return false;
    if (lane.gapAt === null && lane.held.size > 0 && !lane.held.has(lane.next)) lane.gapAt = now;
    return true;
  }

  /** The next clip to play, or null when none is ready (nothing queued, or a gap still held). */
  next(now: number): string | null {
    const p = this.plain.shift();
    if (p !== undefined) return p;
    for (const lane of this.lanes.values()) {
      const id = this.take(lane, now);
      if (id !== null) return id;
    }
    return null;
  }

  /** The clip was taken (fetched ahead) but a newer turn started since: it is not played. */
  stale(id: string): boolean {
    const turn = this.taken.get(id);
    return turn !== undefined && turn !== this.newest;
  }

  /** Ms until a held gap may be skipped; null when nothing is held. */
  retryIn(now: number): number | null {
    let best: number | null = null;
    for (const l of this.lanes.values()) {
      if (l.gapAt === null || l.held.size === 0) continue;
      const left = Math.max(0, l.gapAt + SEQ_WAIT_MS - now);
      best = best === null ? left : Math.min(best, left);
    }
    return best;
  }

  /** A clip is queued (ready now, or held behind a gap). */
  pending(): boolean {
    return this.plain.length > 0 || [...this.lanes.values()].some((l) => l.held.size > 0);
  }

  /** A turn was partly taken and its end frame has not come: more of it may follow. */
  open(): boolean {
    return [...this.lanes.values()].some((l) => l.endSeq === null && l.next > 0);
  }

  /** The manager's current turn got its end frame and every clip of it has been taken. */
  over(managerId?: string): boolean {
    const l = this.lanes.get(managerId ?? "");
    return !!l && l.endSeq !== null && l.held.size === 0;
  }

  /** Forgets the manager's turn once it is over (its late frames are then dropped). */
  settle(managerId?: string): void {
    const key = managerId ?? "";
    const l = this.lanes.get(key);
    if (l && this.over(managerId)) { this.retire(l.turn); this.lanes.delete(key); }
  }

  clear(): void { this.plain.length = 0; this.lanes.clear(); }

  /** The owner cut the reply short (T-877): what is queued is dropped, and so are late clips and frames of the turns playing now. */
  cut(): void {
    for (const l of this.lanes.values()) this.retire(l.turn);
    this.clear();
    this.newest = null; // a clip of a cut turn already fetched ahead is stale too
  }

  private take(l: Lane, now: number): string | null {
    if (l.held.size === 0) return null;
    if (!l.held.has(l.next)) {
      const waited = l.gapAt !== null && now - l.gapAt >= SEQ_WAIT_MS;
      if (l.endSeq === null && !waited) return null;
      l.next = Math.min(...l.held.keys()); // the missing chunk failed: go on with the one after it
    }
    const id = l.held.get(l.next)!;
    l.held.delete(l.next);
    l.next++;
    l.gapAt = l.held.size > 0 && !l.held.has(l.next) ? now : null;
    this.taken.set(id, l.turn);
    if (this.taken.size > TAKEN_MAX) this.taken.delete(this.taken.keys().next().value!);
    return id;
  }

  private retire(turn: string): void {
    if (this.gone.includes(turn)) return;
    this.gone.push(turn);
    if (this.gone.length > GONE_MAX) this.gone.shift();
  }
}
