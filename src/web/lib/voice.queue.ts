// The order spoken reply clips play in (docs/plans/streamed-voice-replies-t802.md, part C). The host sends one clip per sentence chunk,
// tagged with the reply's `turn` and its `seq`, then a closing `end` frame (no audio). Clips of a turn come out in seq order; a newer turn
// (of any manager: one voice speaks at a time, T-841) drops what is left of the older one, and an older clip already taken (fetched ahead)
// but not played yet is `stale`. A newer turn that `follows` (T-2345) waits behind the older ones instead, of any manager. A missing seq
// (a failed chunk) is skipped after SEQ_WAIT_MS, or at once when the end frame says nothing more is coming. Clips without a turn (notices,
// an older host) play in arrival order. Pure: the caller gives the time.

/** `quick`: a clip of the quick sentence, which answers the message being sent. */
export interface QueuedClip { id: string; managerId?: string; turn?: string; seq?: number; follows?: boolean; end?: boolean; quick?: boolean }

/** How long a gap in a turn's seqs is held before the clips after it play. */
export const SEQ_WAIT_MS = 3000;
/** Retired turns remembered, so a late frame of one is dropped. */
const GONE_MAX = 32;
/** Taken clips remembered: at least the one a player plays and the three it fetched ahead, with room to spare. */
const TAKEN_MAX = 8;

interface Lane { turn: string; managerId: string; quick: boolean; next: number; held: Map<number, string>; endSeq: number | null; gapAt: number | null }

/** Every clip of the turn has been taken, and its end frame came. */
const isOver = (l: Lane) => l.endSeq !== null && l.held.size === 0;

export class ClipQueue {
  private readonly plain: string[] = [];
  /** The turn being read, then those waiting behind it (managerId "" = none named). */
  private lanes: Lane[] = [];
  private readonly gone: string[] = [];
  private readonly taken = new Map<string, boolean>(); // clip id of a turn -> it was dropped since

  /** Adds a clip or an end frame; false when it was dropped (a stale turn or a malformed frame). */
  push(c: QueuedClip, now: number): boolean {
    if (c.turn === undefined || typeof c.seq !== "number") {
      if (c.end) return false;
      this.plain.push(c.id);
      return true;
    }
    if (this.gone.includes(c.turn)) return false;
    const managerId = c.managerId ?? "";
    let lane = this.lanes.find((l) => l.turn === c.turn);
    if (!lane) {
      const mine = this.lanes[0]?.managerId === managerId;
      const waits = this.lanes.length > 0 && c.follows === true;
      // The end of a turn never heard (cancelled before its first clip) only retires it: it says nothing about the reply being waited for.
      if (c.end) { this.retire(c.turn); if (mine && !waits) this.drop(); return false; }
      if (!waits) { this.drop(); this.outdate(); }
      lane = { turn: c.turn, managerId, quick: c.quick === true, next: 0, held: new Map(), endSeq: null, gapAt: null };
      this.lanes.push(lane);
    }
    if (c.end) lane.endSeq = c.seq;
    else if (c.seq >= lane.next) lane.held.set(c.seq, c.id);
    else return false;
    if (lane.held.has(lane.next)) lane.gapAt = null;
    else if (lane.held.size > 0) lane.gapAt ??= now;
    return true;
  }

  /** The next clip to play, or null when none is ready (nothing queued, or a gap still held). */
  next(now: number): string | null {
    const p = this.plain.shift();
    if (p !== undefined) return p;
    for (let l = this.lanes[0]; l; l = this.lanes[0]) {
      const id = this.take(l, now);
      if (id !== null) return id;
      if (this.lanes.length === 1 || l.held.size > 0) return null;
      if (l.endSeq === null) { // its end is still to come, or was lost: the turn behind it is not held up for long
        l.gapAt ??= now;
        if (now - l.gapAt < SEQ_WAIT_MS) return null;
      }
      this.retire(l.turn);
      this.lanes.shift();
    }
    return null;
  }

  /** The clip was taken (fetched ahead) but its turn was dropped since: it is not played. */
  stale(id: string): boolean {
    return this.taken.get(id) === true;
  }

  /** Ms until a held gap may be skipped; null when nothing is held. */
  retryIn(now: number): number | null {
    const l = this.lanes[0];
    return !l || l.gapAt === null || !this.lanes.some((x) => x.held.size > 0) ? null : Math.max(0, l.gapAt + SEQ_WAIT_MS - now);
  }

  /** A clip is queued (ready now, or held behind a gap or an earlier turn). */
  pending(): boolean {
    return this.plain.length > 0 || this.lanes.some((l) => l.held.size > 0);
  }

  /** A turn was partly taken and its end frame has not come: more of it may follow. */
  open(): boolean {
    return this.lanes.some((l) => l.endSeq === null && l.next > 0);
  }

  /** The manager's turns, also the waiting ones, all got their end frame and every clip of them has been taken. */
  over(managerId?: string): boolean {
    const mine = this.of(managerId);
    return mine.length > 0 && mine.every(isOver);
  }

  /** Forgets the manager's turns once they are over (their late frames are then dropped). A quick sentence with clips still to come
   *  stays: its end frame may arrive before them. */
  settle(managerId?: string): void {
    if (this.over(managerId)) this.drop(this.of(managerId).filter((l) => !(l.quick && l.next < l.endSeq!)));
  }

  clear(): void { this.plain.length = 0; this.lanes = []; }

  /** The owner cut the reply short (T-877): what is queued is dropped, and so are late clips and frames of the turns playing or waiting. */
  cut(): void {
    this.drop();
    this.clear();
    this.outdate(); // a clip of a cut turn already fetched ahead is stale too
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
    this.taken.set(id, false);
    if (this.taken.size > TAKEN_MAX) this.taken.delete(this.taken.keys().next().value!);
    return id;
  }

  private of(managerId = ""): Lane[] {
    return this.lanes.filter((l) => l.managerId === managerId);
  }
  /** These queued turns (all of them) are not played any more. */
  private drop(lanes = this.lanes): void {
    for (const l of lanes) this.retire(l.turn);
    this.lanes = this.lanes.filter((l) => !lanes.includes(l));
  }
  /** The clips taken so far belong to a dropped turn. */
  private outdate(): void {
    for (const id of this.taken.keys()) this.taken.set(id, true);
  }
  private retire(turn: string): void {
    if (this.gone.includes(turn)) return;
    this.gone.push(turn);
    if (this.gone.length > GONE_MAX) this.gone.shift();
  }
}
