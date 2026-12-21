import type { VoiceLang } from "./voice.types.ts";

// Which spoken reply has the floor (T-841). One voice speaks at a time: a newer reply that starts while an older one is still being read
// out (chunks left to send, or clips the tab is likely still playing) stops the older one, and leads with a short spoken bridge.

/** About how long a tab takes to read one character aloud; used to guess when the clips sent so far end. */
export const SPOKEN_MS_PER_CHAR = 70;
/** What a reply that cut an older one short starts with, in the owner's language. */
export const BRIDGE: Record<VoiceLang, string> = { id: "Oh Pak, ada kabar baru.", en: "Quick update." };

export class ReplyFloor {
  private cur: { turn: string; stop: () => void; open: boolean } | null = null;
  private until = 0;
  constructor(private readonly now: () => number) {}

  /** `turn` starts speaking; the one before it is stopped when it is still being read out. True = it was cut short. */
  take(turn: string, stop: () => void): boolean {
    const prev = this.cur;
    this.cur = { turn, stop, open: true };
    const busy = !!prev && prev.turn !== turn && (prev.open || this.now() < this.until);
    if (busy) {
      prev!.stop();
      this.until = this.now(); // the tab drops the older clips it still holds once the newer one's first clip arrives
    }
    return busy;
  }

  /** The owner cut the reply being read out short (T-877): it stops like one a newer reply cut (nothing more is made or sent, no `end`
   *  frame). True when a reply was still being read out. */
  stop(): boolean {
    const c = this.cur;
    if (!c || !(c.open || this.now() < this.until)) return false;
    c.stop();
    c.open = false;
    this.until = this.now();
    return true;
  }

  /** A clip of `turn` went to a tab: it plays after what is queued there. */
  sent(turn: string, text: string): void {
    if (this.cur?.turn !== turn) return;
    this.until = Math.max(this.until, this.now()) + text.length * SPOKEN_MS_PER_CHAR;
  }

  /** `turn` has nothing more to send. */
  done(turn: string): void {
    if (this.cur?.turn === turn) this.cur.open = false;
  }
}
