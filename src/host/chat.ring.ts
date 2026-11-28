import type { ToolUse, UiEvent } from "./chat.events.ts";

/** Ring caps (spec §5.5). */
export const RING_MAX_EVENTS = 2000;
export const RING_MAX_BYTES = 2 * 1024 * 1024;

interface Entry {
  e: UiEvent;
  size: number;
}

// ponytail: size = JSON string length (UTF-16 units, not UTF-8 bytes); close enough for a memory cap.
const sizeOf = (e: UiEvent) => JSON.stringify(e).length;

/**
 * UI events of the current turn for late subscribers. A `lifecycle` `started` event begins a new turn and clears it.
 * Consecutive deltas of the same message and kind merge into one; past either cap the oldest events drop
 * (the newest one is always kept).
 */
export class Ring {
  private entries: Entry[] = [];
  private bytes = 0;

  constructor(
    private readonly maxEvents = RING_MAX_EVENTS,
    private readonly maxBytes = RING_MAX_BYTES,
  ) {}

  push(e: UiEvent): void {
    if (e.type === "lifecycle" && e.state === "started") this.clear();
    const last = this.entries.at(-1);
    if (e.type === "delta" && last?.e.type === "delta" && last.e.msgId === e.msgId && last.e.kind === e.kind) {
      last.e = { ...last.e, text: last.e.text + e.text };
      const added = JSON.stringify(e.text).length - 2; // incremental: re-measuring the whole text is quadratic
      last.size += added;
      this.bytes += added;
    } else {
      const entry = { e: { ...e }, size: sizeOf(e) };
      this.entries.push(entry);
      this.bytes += entry.size;
    }
    while (this.entries.length > 1 && (this.entries.length > this.maxEvents || this.bytes > this.maxBytes)) {
      this.bytes -= this.entries.shift()!.size;
    }
  }

  clear(): void {
    this.entries = [];
    this.bytes = 0;
  }

  /** Copy of the buffered events, oldest first. */
  snapshot(): UiEvent[] {
    return this.entries.map((x) => x.e);
  }

  /** Approximate buffered size (see `sizeOf`). */
  get size(): number {
    return this.bytes;
  }

  /** Tool calls started in the buffer with no tool_result yet. */
  openToolCalls(): ToolUse[] {
    const open = new Map<string, ToolUse>();
    for (const { e } of this.entries) {
      if (e.type === "message") for (const t of e.toolUses) open.set(t.id, t);
      else if (e.type === "tool_result") open.delete(e.toolUseId);
    }
    return [...open.values()];
  }
}
