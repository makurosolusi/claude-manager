import { useEffect, useRef } from "react";
import { keepLitInView, LitWords, useWordIndex } from "@/components/subtitle.bar.tsx";
import type { SubtitleLine } from "@/lib/subtitle.store.ts";
import { words } from "../../lang/lang.ts";

const SAY = words(
  { region: "Companion speech", you: "You:" },
  { region: "Ucapan pendamping", you: "Anda:" },
);

// The companion's speech bubble (T-879): the same subtitle line as the Workspace's SubtitleBar (subtitle.store.ts) with the same word
// highlight as the voice reaches it, on every page, and under it the owner's own live words while he speaks (T-911). Each is two lines
// tall, always showing the newest words: the lit word's line, or the end once the clip stopped. On an open chat the SubtitleBar and the
// composer show them instead (companion.layer.tsx bubbleLine, liveWords), so the two never show at once.

const LINE = "block max-h-[2.8em] overflow-hidden leading-[1.4]";

/** The speech bubble: the manager's sentence being read with its spoken word lit, and the owner's live words; nothing when neither. */
export function SpeechBubble({ cur, live }: { cur: SubtitleLine | null; live: string }) {
  const word = useWordIndex(cur);
  const said = useRef<HTMLSpanElement>(null);
  const heard = useRef<HTMLSpanElement>(null);
  useEffect(() => {
    const el = said.current;
    if (!el) return;
    if (word >= 0) keepLitInView(el, word);
    else el.scrollTop = el.scrollHeight; // the clip ended: its newest end
  }, [cur, word]);
  useEffect(() => { if (heard.current) heard.current.scrollTop = heard.current.scrollHeight; }, [live]); // the owner's newest words
  if (!cur && !live) return null;
  return (
    <div role="region" aria-label={SAY().region} className="relative flex max-w-64 flex-col gap-1 rounded-2xl border border-tone-info-border bg-card/95 px-3 py-1.5 text-sm text-foreground shadow-lg backdrop-blur-sm">
      {cur && <span ref={said} aria-live="off" data-line="manager" className={LINE}><LitWords text={cur.text} lit={word} /></span>}
      {live && <span ref={heard} aria-live="off" data-line="owner" className={`${LINE} italic text-muted-foreground`}><span className="sr-only">{SAY().you} </span>{live}</span>}
    </div>
  );
}
