import { useEffect, useRef } from "react";
import { keepLitInView, LitWords, useWordIndex } from "@/components/subtitle.bar.tsx";
import type { SubtitleLine } from "@/lib/subtitle.store.ts";

// The companion's speech bubble (T-879): the same subtitle line as the Workspace's SubtitleBar (subtitle.store.ts) with the same word
// highlight as the voice reaches it, on every page. Two lines tall, always showing the newest words: the lit word's line, or the end
// once the clip stopped. On an open chat the SubtitleBar shows the line instead (companion.layer.tsx bubbleLine), so the two never show at once.

/** The speech bubble: the sentence being read with its spoken word lit, or the owner's live words; nothing when neither. */
export function SpeechBubble({ cur, live }: { cur: SubtitleLine | null; live: string }) {
  const word = useWordIndex(cur);
  const box = useRef<HTMLSpanElement>(null);
  useEffect(() => {
    const el = box.current;
    if (!el) return;
    if (cur && word >= 0) keepLitInView(el, word);
    else el.scrollTop = el.scrollHeight; // the clip ended, or the owner's live words: their newest end
  }, [cur, word, live]);
  if (!cur && !live) return null;
  return (
    <div role="region" aria-label="Companion speech" className="relative max-w-64 rounded-2xl border border-tone-info-border bg-card/95 px-3 py-1.5 text-sm text-foreground shadow-lg backdrop-blur-sm">
      <span ref={box} aria-live="off" className={`block max-h-[2.8em] overflow-hidden leading-[1.4] ${cur ? "" : "italic text-muted-foreground"}`}>
        {cur ? <LitWords text={cur.text} lit={word} /> : live}
      </span>
    </div>
  );
}
