import { useEffect, useRef } from "react";
import { words } from "../../lang/lang.ts";

const SAY = words(
  { region: "Companion speech", you: "You:" },
  { region: "Ucapan pendamping", you: "Anda:" },
);

// The companion's speech bubble (T-879): the owner's own live words while he speaks (T-911), two lines tall, always showing the newest
// ones. On an open chat the composer shows them instead (companion.layer.tsx liveWords). What a manager says is marked in its own
// message (reading.mark.tsx) and never written here (T-2748).

const LINE = "block max-h-[2.8em] overflow-hidden leading-[1.4]";

/** The speech bubble with the owner's live words; nothing while there are none. */
export function SpeechBubble({ live }: { live: string }) {
  const heard = useRef<HTMLSpanElement>(null);
  useEffect(() => { if (heard.current) heard.current.scrollTop = heard.current.scrollHeight; }, [live]); // the owner's newest words
  if (!live) return null;
  return (
    <div role="region" aria-label={SAY().region} className="relative flex max-w-64 flex-col gap-1 rounded-2xl border border-tone-info-border bg-card/95 px-3 py-1.5 text-sm text-foreground shadow-lg backdrop-blur-sm">
      <span ref={heard} aria-live="off" data-line="owner" className={`${LINE} italic text-muted-foreground`}><span className="sr-only">{SAY().you} </span>{live}</span>
    </div>
  );
}
