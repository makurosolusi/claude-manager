import { useSyncExternalStore, type ReactNode } from "react";
import { MousePointer2, X } from "lucide-react";
import { getFocusPick, onFocusPick, setFocusPick, splitPointing, type FocusContext } from "@/lib/companion.focus.ts";

// What the owner points at, as he sees it: a chip at the composer before sending, and under his words in the sent bubble.

const CHIP = "inline-flex max-w-full min-w-0 items-center gap-1.5 rounded-lg border bg-background text-xs text-muted-foreground";

export function PickChip({ pick, onRemove }: { pick: FocusContext; onRemove: () => void }) {
  return (
    <div className="flex px-3 pt-3">
      <span className={`${CHIP} py-1 pr-1 pl-2`}>
        <MousePointer2 aria-hidden className="size-3.5 flex-none" />
        <span className="truncate">Pointing at: {pick.label || pick.role}</span>
        <button type="button" aria-label="Remove what you point at" onClick={onRemove} className="inline-flex size-7 flex-none items-center justify-center rounded-md outline-hidden hover:bg-accent focus-visible:outline-2 focus-visible:outline-solid focus-visible:outline-ring max-sm:size-11">
          <X aria-hidden className="size-3.5" />
        </button>
      </span>
    </div>
  );
}

/** The composer's chip for the pick that goes with the next message; `onRemoved` puts focus back. */
export function PointingChip({ onRemoved }: { onRemoved?: () => void }) {
  const pick = useSyncExternalStore(onFocusPick, getFocusPick, getFocusPick);
  return pick ? <PickChip pick={pick} onRemove={() => { setFocusPick(null); onRemoved?.(); }} /> : null;
}

/** A sent message's text with its trailing pointing line shown as a quiet chip; `children` renders the words. */
export function SentText({ text, children }: { text: string; children: (words: string) => ReactNode }) {
  const { text: words, pointing } = splitPointing(text);
  if (!pointing) return <>{children(text)}</>;
  return (
    <>
      {words && children(words)}
      <span className="mt-1 flex justify-end">
        <span title={pointing.line} className={`${CHIP} px-2`}>
          <MousePointer2 aria-hidden className="size-3 flex-none" />
          <span className="truncate">{pointing.sure ? "Pointing at" : "May be pointing at"}: {pointing.label}</span>
        </span>
      </span>
    </>
  );
}
