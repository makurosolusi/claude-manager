import type { VoiceItem } from "./voice.types.ts";

/** A push and a card for the same event arrive under different keys; the same "done" text within this window is one. */
export const EVENT_DEDUPE_MS = 2 * 60_000;

const norm = (s: string) => s.toLowerCase().replace(/\s+/g, " ").trim();

/** Remembers recent "done" items and says whether a new one repeats one of them (same manager, or a push whose manager is unknown). */
export function createEventDedupe() {
  const recent: { who: string; push: boolean; text: string; at: number }[] = [];
  return {
    /** True when `item` repeats a recent one; otherwise it is remembered. */
    repeats(item: VoiceItem, now: number): boolean {
      while (recent.length && now - recent[0]!.at >= EVENT_DEDUPE_MS) recent.shift();
      const push = item.source?.startsWith("push:") ?? false;
      const text = norm(item.text);
      const hit = text.length > 0 && recent.some((r) => (r.push || push || r.who === item.who) && (r.text.includes(text) || text.includes(r.text)));
      if (!hit) recent.push({ who: item.who, push, text, at: now });
      return hit;
    },
  };
}
