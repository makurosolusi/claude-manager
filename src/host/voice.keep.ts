import type { HostEvent } from "./host.types.ts";

// What was said lately, for a dashboard server that starts: what was made while none listened, and what the last one took with it before a
// page had it. The pages say which of it they are done with (server/voice.relay.ts).

type Spoken = Extract<HostEvent, { type: "voice" }>;
export const VOICE_KEEP_MS = 60_000;
const KEEP_MAX = 512;

export class VoiceKeep {
  private kept: { ev: Spoken; at: number }[] = [];
  constructor(private readonly now: () => number = Date.now) {}

  put(ev: Spoken): void {
    if ("stop" in ev && ev.stop) this.kept = []; // he stopped the reply
    this.kept.push({ ev, at: this.now() });
    if (this.kept.length > KEEP_MAX) this.kept.shift();
  }

  /** Oldest first. */
  lately(): Spoken[] {
    const from = this.now() - VOICE_KEEP_MS;
    this.kept = this.kept.filter((k) => k.at >= from);
    return this.kept.map((k) => k.ev);
  }
}
