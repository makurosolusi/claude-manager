import type { VoiceLang } from "./voice.types.ts";

// Which spoken reply has the floor (T-841). One manager's voice speaks at a time. A later turn of the same manager waits in the tab behind
// the one being read, however long that is: a report is read to its end (T-2345). Another manager's reply waits here while the end of a turn
// is read or a message is still being made; else it stops the first one and leads with a short spoken bridge. Who waited longest goes first:
// a manager that writes on lets another one in between two of its messages.

/** About how long a tab takes to read one character aloud; used to guess when the clips sent so far end. */
export const SPOKEN_MS_PER_CHAR = 76;
/** A tab's speech is made at most this far ahead of what is being heard. */
export const AHEAD_MS = 60_000;
/** How often a waiting reply looks whether it may speak. */
export const FLOOR_STEP_MS = 200;
/** What a reply that cut an older one short starts with, in the owner's language. */
export const BRIDGE: Record<VoiceLang, string> = { id: "Oh, ada kabar baru.", en: "Quick update." };
const OTHER_WHY = "another manager's reply took over";

/** Called when a turn loses the floor: why, how many characters the tab has and did not play yet, and whether what its manager still has
 *  waiting stops too (the owner stopped it) or comes later (another manager took over). */
type Stop = (why: string, unheard: number, all: boolean) => void;
/** The manager's turn has ended, though words of it may still wait to be made. */
type Over = () => boolean;
/** One turn on the floor. `open` = a message of it is being made; `done` = nothing more of the turn will come; `owed` = characters queued
 *  and not sent yet. */
interface Lane { turn: string; managerId: string; stop: Stop; over: Over; open: boolean; done: boolean; owed: number }
export interface Waiter { managerId: string; gone: () => boolean; stop: Stop; over?: Over }

/** How long a WAV clip plays (data bytes / byte rate); null for any other or a damaged clip. */
export function clipMs(audio: Uint8Array): number | null {
  const tag = (at: number) => String.fromCharCode(...audio.subarray(at, at + 4));
  if (audio.length < 12 || tag(0) !== "RIFF" || tag(8) !== "WAVE") return null;
  const view = new DataView(audio.buffer, audio.byteOffset, audio.byteLength);
  let rate = 0;
  for (let at = 12; at + 8 <= audio.length; ) {
    const size = view.getUint32(at + 4, true);
    if (tag(at) === "fmt " && at + 20 <= audio.length) rate = view.getUint32(at + 16, true);
    // a WAV written as a stream may declare more data than it holds
    if (tag(at) === "data") return rate ? (Math.min(size, audio.length - at - 8) / rate) * 1000 || null : null;
    at += 8 + size + (size % 2);
  }
  return null;
}

export class ReplyFloor {
  /** The turn being read, then those behind it. */
  private lanes: Lane[] = [];
  /** What the tab has, in the order it plays. */
  private clips: { turn: string; until: number; chars: number }[] = [];
  private readonly waiting = new Set<Waiter>();
  constructor(private readonly now: () => number, private readonly stepMs = FLOOR_STEP_MS) {}

  /** Calls `seat` once a message of `w.managerId` may speak, never when it is `gone` before that. `cut` = another manager's reading was
   *  stopped for it; `follows` = the tab may still hold what it has to wait behind. */
  async enter(w: Waiter, seat: (r: { cut: boolean; follows: boolean }) => void): Promise<void> {
    this.waiting.add(w);
    try {
      for (; !w.gone(); await Bun.sleep(this.stepMs)) {
        if (!w.over?.() && this.waitedLonger(w)) continue;
        const others = this.lanes.filter((l) => l.managerId !== w.managerId);
        const busy = others.filter((l) => this.held(l));
        const cut = busy.length > 0 && busy.every((l) => !l.open && !l.done && !l.over());
        if (busy.length && !cut) continue;
        const stale = others.filter((l) => !l.done); // silent between two messages: the tabs forget that turn
        this.halt(stale, OTHER_WHY, false);
        return seat({ cut, follows: stale.length === 0 && this.lanes.length > 0 });
      }
    } finally {
      this.waiting.delete(w);
    }
  }

  /** `turn` starts speaking, or speaks again; `stop` is called when it loses the floor. */
  take(turn: string, stop: Stop, managerId: string, over: Over = () => false): void {
    const own = this.lanes.find((l) => l.turn === turn);
    if (own) own.open = true;
    else this.lanes = [...this.lanes.filter((l) => !l.done || this.held(l)), { turn, managerId, stop, over, open: true, done: false, owed: 0 }];
  }

  /** How long what `managerId` already has to read still takes. */
  ahead(managerId: string): number {
    const mine = this.lanes.filter((l) => l.managerId === managerId);
    const until = this.clips.findLast((c) => mine.some((l) => l.turn === c.turn))?.until ?? 0;
    return Math.max(0, until - this.now()) + mine.reduce((n, l) => n + l.owed, 0) * SPOKEN_MS_PER_CHAR;
  }

  /** Returns once no more than AHEAD_MS of `managerId`'s speech is still ahead, or once `gone`. */
  async room(managerId: string, gone: () => boolean): Promise<void> {
    while (!gone() && this.ahead(managerId) > AHEAD_MS) await Bun.sleep(this.stepMs);
  }

  /** `managerId` has turns that were read, or are. */
  has(managerId: string): boolean {
    return this.lanes.some((l) => l.managerId === managerId);
  }

  /** The owner stopped the voice, of one manager or of all: every turn of it stops, also those that wait (nothing more is made or sent, no
   *  `end` frame). True when something was still being read out. */
  stop(why: string, managerId?: string): boolean {
    const mine = (x: { managerId: string }) => managerId === undefined || x.managerId === managerId;
    const lanes = this.lanes.filter(mine);
    const busy = lanes.some((l) => this.held(l));
    this.halt(lanes, why, true);
    for (const w of [...this.waiting].filter(mine)) w.stop(why, 0, true);
    return busy;
  }

  /** `chars` more (or fewer) of `turn` are queued and not sent. */
  queued(turn: string, chars: number): void {
    const l = this.lanes.find((x) => x.turn === turn);
    if (l) l.owed += chars;
  }

  /** A clip of `turn` went to a tab: it plays after what is queued there, for `ms` when its length is known. */
  sent(turn: string, chars: number, ms: number | null = null): void {
    if (!this.lanes.some((l) => l.turn === turn)) return;
    this.clips = this.clips.filter((c) => c.until > this.now());
    this.clips.push({ turn, chars, until: this.until() + (ms ?? chars * SPOKEN_MS_PER_CHAR) });
  }

  /** `turn` has nothing to send for now (its manager works on), or with `over` nothing more at all. */
  rest(turn: string, over = false): void {
    const l = this.lanes.find((x) => x.turn === turn);
    if (l) Object.assign(l, { open: false, done: over });
  }

  /** When the tab has probably played all it was sent. */
  until(): number {
    return Math.max(this.clips.at(-1)?.until ?? 0, this.now());
  }

  /** Another manager asked before `w` and still waits. */
  private waitedLonger(w: Waiter): boolean {
    for (const x of this.waiting) {
      if (x === w) return false;
      if (x.managerId !== w.managerId && !x.gone()) return true;
    }
    return false;
  }
  private unheard(l: Lane): number {
    return this.clips.reduce((n, c) => (c.turn === l.turn && c.until > this.now() ? n + c.chars : n), 0);
  }
  private held(l: Lane): boolean {
    return l.open || l.owed > 0 || (l.over() && !l.done) || this.unheard(l) > 0;
  }
  private halt(lanes: Lane[], why: string, all: boolean): void {
    const left = lanes.map((l) => this.unheard(l));
    this.lanes = this.lanes.filter((l) => !lanes.includes(l));
    this.clips = this.clips.filter((c) => !lanes.some((l) => l.turn === c.turn));
    lanes.forEach((l, i) => l.stop(why, left[i]!, all));
  }
}
