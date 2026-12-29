import type { VoiceLang } from "./voice.types.ts";

// Which spoken reply has the floor (T-841). One manager's voice speaks at a time: a reply that starts while another manager's is still
// being read out (chunks left to send, or clips the tab is likely still playing) stops that one, and leads with a short spoken bridge.
// A later turn of the same manager waits behind the one being read (T-2345), until too much is waiting: the owner should hear the present.

/** About how long a tab takes to read one character aloud; used to guess when the clips sent so far end. */
export const SPOKEN_MS_PER_CHAR = 70;
/** With more speech than this still ahead, a newer message cuts in instead of waiting. */
export const BACKLOG_MS = 180_000;
/** What a reply that cut an older one short starts with, in the owner's language. */
export const BRIDGE: Record<VoiceLang, string> = { id: "Oh, ada kabar baru.", en: "Quick update." };

/** One turn on the floor. `open` = a message of it is being made; `done` = nothing more of the turn will come. */
interface Lane { turn: string; managerId?: string; stop: () => void; open: boolean; done: boolean }

export class ReplyFloor {
  /** The turn being read, then those waiting behind it: always of one manager. */
  private lanes: Lane[] = [];
  private until = 0;
  constructor(private readonly now: () => number) {}

  /** Makes room for a message of `managerId`: what is read out now is stopped, unless the message may wait behind it. `answer` = it answers
   *  the owner himself, so it never waits. True = something was cut short. */
  clear(managerId?: string, answer = false): boolean {
    const waits = !answer && this.behind(managerId) && this.until - this.now() <= BACKLOG_MS;
    return waits ? false : this.stop();
  }

  /** Turns of `managerId` hold the floor: a new one of it waits behind them. */
  behind(managerId?: string): boolean {
    return managerId !== undefined && this.lanes.length > 0 && this.lanes.every((l) => l.managerId === managerId);
  }

  /** `turn` starts speaking, or speaks again; `stop` is called when it loses the floor. True = another reply was cut short for it. */
  take(turn: string, stop: () => void, managerId?: string): boolean {
    const cut = this.clear(managerId);
    const own = this.lanes.find((l) => l.turn === turn);
    if (own) own.open = true;
    else this.lanes = [...this.lanes.filter((l) => !l.done), { turn, managerId, stop, open: true, done: false }];
    return cut;
  }

  /** The owner cut the reply being read out short (T-877), or a newer one did: every turn stops (nothing more is made or sent, no `end`
   *  frame). True when a reply was still being read out. A turn that is silent between two messages stops too: the tabs forget it. */
  stop(): boolean {
    const heard = this.now() < this.until;
    const stopped = this.lanes.filter((l) => !l.done || heard);
    const busy = heard || stopped.some((l) => l.open);
    this.lanes = [];
    this.until = this.now(); // the tab drops the older clips it still holds once the newer one's first clip arrives
    for (const l of stopped) l.stop();
    return busy;
  }

  /** A clip of `turn` went to a tab: it plays after what is queued there. */
  sent(turn: string, text: string): void {
    if (!this.lanes.some((l) => l.turn === turn)) return;
    this.until = Math.max(this.until, this.now()) + text.length * SPOKEN_MS_PER_CHAR;
  }

  /** `turn` has nothing to send for now (its manager works on), or with `over` nothing more at all. */
  rest(turn: string, over = false): void {
    const l = this.lanes.find((x) => x.turn === turn);
    if (l) Object.assign(l, { open: false, done: over });
  }

  /** `turn` has nothing more to send. */
  done(turn: string): void {
    this.rest(turn, true);
  }
}
