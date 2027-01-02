import { useLayoutEffect, useRef } from "react";
import { setPassage, type Passage } from "@/lib/reading.follow.ts";
import { readAlong } from "@/lib/reading.light.ts";
import { useReading } from "@/lib/reading.use.ts";
import { useSubtitle } from "@/lib/subtitle.store.ts";

/** The mark on a message while it is read aloud. It sits in every answer's row and looks by itself, so the row is not drawn again. */
export function ReadingMark({ id }: { id: string }) {
  const state = useReading(id);
  return state && <Edge id={id} paused={state === "paused"} />;
}

/** A soft edge around the row; paused: grey and still. Nothing lies over the text: Pause and Stop are in the message box. */
function Edge({ id, paused }: { id: string; paused: boolean }) {
  const line = useRef<HTMLSpanElement>(null);
  const { cur } = useSubtitle();
  useLayoutEffect(() => {
    const row = line.current?.parentElement;
    if (!row || !cur || cur.msgId !== id) return;
    const tell = (at: Passage["at"]) => setPassage({ id: cur.id, turn: cur.turn, managerId: cur.managerId, msgId: id, row, at });
    const light = readAlong(row, cur, () => tell(light.at));
    tell(light.at);
    return light.stop;
  }, [cur, id]);
  return (
    <>
      <span aria-hidden className={`pointer-events-none absolute -inset-2 rounded-xl ring-2 max-sm:inset-x-1 ${paused ? "ring-border" : "ring-tone-info-border motion-safe:animate-pulse"}`} />
      {/* Says which row is read: the following and the chat's row styles look for it. */}
      <span ref={line} aria-hidden data-reading="" hidden />
    </>
  );
}
