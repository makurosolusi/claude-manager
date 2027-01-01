import { useLayoutEffect, useRef } from "react";
import { ActMark } from "@/components/act.mark.tsx";
import { dockedBar, SpeechIcons } from "@/components/speech.buttons.tsx";
import { shownRect } from "@/lib/move.ts";
import { setPassage, type Passage } from "@/lib/reading.follow.ts";
import { readAlong } from "@/lib/reading.light.ts";
import { useReading } from "@/lib/reading.use.ts";
import { useSubtitle } from "@/lib/subtitle.store.ts";
import { words } from "../../lang/lang.ts";

const SAY = words({ strip: "Being read aloud" }, { strip: "Sedang dibacakan" });

/** The mark on a message while it is read aloud. It sits in every answer's row and looks by itself, so the row is not drawn again. */
export function ReadingMark({ id }: { id: string }) {
  const state = useReading(id);
  return state && <Strip id={id} paused={state === "paused"} />;
}

/** A soft edge around the row, and the sound bars with Pause and Stop, which stay in view while the row scrolls under them. Paused: grey and still. */
function Strip({ id, paused }: { id: string; paused: boolean }) {
  const line = useRef<HTMLDivElement>(null);
  const bar = useRef<HTMLDivElement>(null);
  const { cur } = useSubtitle();
  useLayoutEffect(() => {
    const row = line.current?.parentElement;
    if (!row || !cur || cur.msgId !== id) return;
    const tell = (at: Passage["at"]) => setPassage({ id: cur.id, turn: cur.turn, managerId: cur.managerId, msgId: id, row, at });
    const light = readAlong(row, cur, () => tell(light.at));
    tell(light.at);
    return light.stop;
  }, [cur, id]);
  useLayoutEffect(() => { // the small bar stays away while this one can be seen (on a phone the list may lie over the chat)
    const el = bar.current;
    if (!el) return;
    const leave = () => { if (dockedBar.get() === el) dockedBar.set(null); };
    const look = () => { if (shownRect(el) && !el.closest("[inert]")) dockedBar.set(el); else leave(); };
    look();
    const seen = new IntersectionObserver(look, { threshold: [0, 1] });
    seen.observe(el);
    const covered = new MutationObserver(look);
    covered.observe(document.body, { subtree: true, attributes: true, attributeFilter: ["inert"] });
    return () => { seen.disconnect(); covered.disconnect(); leave(); };
  }, []);
  return (
    <>
      <span aria-hidden className={`pointer-events-none absolute -inset-2 rounded-xl ring-2 max-sm:inset-x-1 ${paused ? "ring-border" : "ring-tone-info-border motion-safe:animate-pulse"}`} />
      {/* No height of its own: the text does not move when the reading starts or ends. */}
      <div ref={line} data-reading="" className="sticky top-9 z-10 -mb-2 h-0 max-sm:top-12">
        <div ref={bar} role="group" aria-label={SAY().strip} className={`absolute right-0 -bottom-1.5 flex items-center rounded-full border bg-popover pr-1 pl-3 text-popover-foreground shadow-sm ${paused ? "border-border" : "border-tone-info-border"}`}>
          <ActMark act="speak" still={paused} className={`mr-1 ${paused ? "text-muted-foreground" : ""}`} />
          <SpeechIcons paused={paused} />
        </div>
      </div>
    </>
  );
}
