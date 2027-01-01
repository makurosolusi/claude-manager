import { useEffect, useSyncExternalStore, type RefObject } from "react";
import { findSpoken } from "@/lib/subtitle.scroll.ts";
import { getSubtitle, onSubtitle, placeLine } from "@/lib/subtitle.store.ts";
import { getSpeech, onSpeechChange } from "@/lib/voice.stop.ts";

const either = (f: () => void) => { const offs = [onSubtitle(f), onSpeechChange(f)]; return () => offs.forEach((off) => off()); };

/** Whether one of these messages is being read aloud now. It changes when the reading starts, pauses or ends, never with a word. */
export function useReading(ids: string | readonly string[]): "speaking" | "paused" | null {
  const now = () => {
    const id = getSubtitle().cur?.msgId;
    if (id === undefined || !(typeof ids === "string" ? ids === id : ids.includes(id))) return null;
    return getSpeech().state === "paused" ? "paused" : "speaking"; // between two clips nothing plays for a moment: still being read
  };
  return useSyncExternalStore(either, now, now);
}

/** For a host that does not say which message a clip reads: looks for its words in this chat. */
export function useSpokenRow(box: RefObject<HTMLElement | null>, managerId: string): void {
  useEffect(() => {
    const look = () => {
      const { cur } = getSubtitle();
      if (!cur || cur.msgId !== undefined || !box.current || (cur.managerId ?? managerId) !== managerId) return;
      const row = findSpoken(box.current, cur.text);
      const id = row?.dataset.mid ?? row?.dataset.move;
      if (id) placeLine(cur.id, id);
    };
    look();
    return onSubtitle(look);
  }, [box, managerId]);
}
