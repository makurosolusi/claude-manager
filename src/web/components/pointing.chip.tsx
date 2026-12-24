import { useSyncExternalStore, type MouseEvent, type ReactNode } from "react";
import { MousePointer2, X } from "lucide-react";
import { locateParam } from "@/lib/chat.locate.ts";
import { getFocusPick, onFocusPick, setFocusPick, splitPointing, type FocusContext } from "@/lib/companion.focus.ts";
import { isChatPath, parseHash, withParams } from "@/lib/hash.route.ts";
import { splitQuote } from "@/lib/selection.actions.ts";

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

/** The part of the chat a question is about. On a chat page it is a button to that place, looked for above the message it stands in. */
function QuoteBack({ quote, find }: { quote: string; find: string }) {
  const words = <span className="line-clamp-3">{quote}</span>;
  const look = "mb-1.5 block w-full border-l-2 pl-2.5 text-left text-sm text-muted-foreground";
  if (typeof location === "undefined" || !isChatPath(parseHash(location.hash).path)) return <span className={look}>{words}</span>;
  const go = (e: MouseEvent) => {
    const asked = e.currentTarget.closest("li")?.id.replace(/^msg-/, "");
    if (asked) location.hash = withParams(parseHash(location.hash), { locate: locateParam({ kind: "quote", asked, words: find }) });
  };
  return <button type="button" onClick={go} aria-label={`Go to what you quoted: ${quote}`} className={`${look} rounded-r-sm hover:text-foreground focus-ring max-sm:min-h-11`}>{words}</button>;
}

/** A sent message's text: a leading quote from the chat links back to its place, a trailing pointing line is a quiet chip; `children` renders the words. */
export function SentText({ text, children }: { text: string; children: (words: string) => ReactNode }) {
  const { text: said, pointing } = splitPointing(text);
  const quoted = splitQuote(said);
  const words = quoted ? quoted.rest : said;
  if (!pointing && !quoted) return <>{children(text)}</>;
  return (
    <>
      {quoted && <QuoteBack quote={quoted.quote} find={quoted.find} />}
      {words && children(words)}
      {pointing && <Pointed pointing={pointing} />}
    </>
  );
}

const Pointed = ({ pointing }: { pointing: NonNullable<ReturnType<typeof splitPointing>["pointing"]> }) => (
  <span className="mt-1 flex justify-end">
    <span title={pointing.line} className={`${CHIP} px-2`}>
      <MousePointer2 aria-hidden className="size-3 flex-none" />
      <span className="truncate">{pointing.sure ? "Pointing at" : "May be pointing at"}: {pointing.label}</span>
    </span>
  </span>
);
