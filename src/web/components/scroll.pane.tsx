import { ArrowDown } from "lucide-react";
import type { ReactNode } from "react";
import { cn } from "@/lib/cn.ts";
import type { useStickToEnd } from "@/lib/stick.bottom.use.ts";
import { words } from "../../lang/lang.ts";

const SAY = words(
  { jump: "Jump to latest", jumpNew: (n: number) => `Jump to latest (${n} new)`, tip: "Jump to latest (End)", arrived: (n: number) => `${n} new ${n === 1 ? "message" : "messages"}` },
  { jump: "Ke pesan terbaru", jumpNew: (n) => `Ke pesan terbaru (${n} baru)`, tip: "Ke pesan terbaru (End)", arrived: (n) => `${n} pesan baru` },
);

/** The floating "Jump to latest" arrow, with how many messages arrived while the reader was scrolled up. */
export function JumpToLatest({ onJump, unseen }: { onJump: () => void; unseen: number }) {
  const t = SAY();
  return (
    <button
      type="button"
      aria-label={unseen > 0 ? t.jumpNew(unseen) : t.jump}
      title={t.tip}
      onClick={onJump}
      // On a phone in the middle: the right edge is where the rows of an answer have their buttons.
      className="absolute right-4 bottom-3 max-sm:right-1/2 max-sm:translate-x-1/2 inline-flex h-9 items-center gap-1.5 rounded-full border bg-background px-3 text-sm shadow-md outline-hidden hover:bg-accent focus-visible:outline-2 focus-visible:outline-solid focus-visible:outline-ring max-sm:min-h-11"
    >
      <ArrowDown aria-hidden className="size-4" />
      {unseen > 0 && <span className="text-xs font-medium tabular-nums">{unseen > 99 ? "99+" : unseen}</span>}
    </button>
  );
}

/** A transcript scroll box that stays pinned to its end and offers Jump to latest while the reader is higher up. */
export function ScrollPane({ scroll, className, children }: { scroll: ReturnType<typeof useStickToEnd>; className?: string; children: ReactNode }) {
  return (
    // An open picture choice keeps a strip under the text for the arrow, so it never lies on an option; always there, so nothing shifts.
    <div className="relative flex min-h-0 flex-1 flex-col [&:has([data-pick-open])>:first-child]:mb-14">
      <div ref={scroll.ref} tabIndex={-1} onScroll={scroll.onScroll} onScrollEnd={scroll.onScrollEnd} onWheel={scroll.onUserScroll} onTouchStart={scroll.onUserScroll} onTouchMove={scroll.onUserScroll} className={cn("min-h-0 flex-1 overflow-x-hidden overflow-y-auto outline-hidden", className)}>{children}</div>
      <span role="status" aria-live="polite" className="sr-only">{!scroll.atBottom && scroll.unseen > 0 ? SAY().arrived(scroll.unseen) : ""}</span>
      {!scroll.atBottom && <JumpToLatest onJump={scroll.jump} unseen={scroll.unseen} />}
    </div>
  );
}
