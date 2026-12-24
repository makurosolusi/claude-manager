import { useSyncExternalStore, type MouseEvent, type ReactNode } from "react";
import { MousePointer2, X } from "lucide-react";
import { Button } from "@/components/ui/button.tsx";
import { locateParam } from "@/lib/chat.locate.ts";
import { getFocusPick, onFocusPick, setFocusPick, splitPointing, type FocusContext } from "@/lib/companion.focus.ts";
import { isChatPath, parseHash, withParams } from "@/lib/hash.route.ts";
import { splitQuote } from "@/lib/selection.actions.ts";
import { taskText } from "@/lib/workspace.team.ts";
import { words } from "../../lang/lang.ts";

// What the owner points at, as he sees it: a chip at the composer before sending, and under his words in the sent bubble.

const SAY = words(
  {
    pointing: "Pointing at", maybe: "May be pointing at", about: "About", remove: "Remove what you point at",
    quoted: (quote: string) => `Go to what you quoted: ${quote}`,
    quick: ["Where does it stand?", "What is still missing?", "What do you need from me?"],
  },
  {
    pointing: "Menunjuk", maybe: "Mungkin menunjuk", about: "Tentang", remove: "Hapus yang Anda tunjuk",
    quoted: (quote) => `Buka bagian yang Anda kutip: ${quote}`,
    quick: ["Sampai mana?", "Apa yang masih kurang?", "Apa yang perlu dari saya?"],
  },
);

const CHIP = "inline-flex max-w-full min-w-0 items-center gap-1.5 rounded-lg border bg-background text-xs text-muted-foreground";

/** A request's title can name a path, and these places do not know the privacy setting: its paths stay masked on screen. */
const shownLabel = (role: string, label: string): string => (role === "task" ? taskText(label, undefined) : label);

export function PickChip({ pick, onRemove }: { pick: FocusContext; onRemove: () => void }) {
  const t = SAY();
  return (
    <span className={`${CHIP} py-1 pr-1 pl-2`}>
      <MousePointer2 aria-hidden className="size-3.5 flex-none" />
      <span className="truncate">{pick.role === "task" ? t.about : t.pointing}: {shownLabel(pick.role, pick.label || pick.role)}</span>
      <button type="button" aria-label={t.remove} onClick={onRemove} className="inline-flex size-7 flex-none items-center justify-center rounded-md outline-hidden hover:bg-accent focus-visible:outline-2 focus-visible:outline-solid focus-visible:outline-ring max-sm:size-11">
        <X aria-hidden className="size-3.5" />
      </button>
    </span>
  );
}

/** One-click questions about the request he points at. */
export function QuickAsks({ onAsk }: { onAsk: (question: string) => void }) {
  return SAY().quick.map((q) => (
    <Button key={q} type="button" size="xs" variant="outline" className="h-auto min-h-6 max-w-full py-1 text-left whitespace-normal max-sm:min-h-11" onClick={() => onAsk(q)}>{q}</Button>
  ));
}

/** The composer's chip for the pick that goes with the next message; `onRemoved` puts focus back. `onAsk` (absent while the box cannot send) sends a quick question at once. */
export function PointingChip({ onRemoved, onAsk }: { onRemoved?: () => void; onAsk?: (question: string) => void }) {
  const pick = useSyncExternalStore(onFocusPick, getFocusPick, getFocusPick);
  if (!pick) return null;
  // A second press before the chip is gone would send the question again without it.
  const ask = (q: string) => { if (getFocusPick() === pick) onAsk!(q); };
  return (
    <div className="flex flex-wrap items-center gap-1.5 px-3 pt-3">
      <PickChip pick={pick} onRemove={() => { setFocusPick(null); onRemoved?.(); }} />
      {pick.role === "task" && onAsk && <QuickAsks onAsk={ask} />}
    </div>
  );
}

/** The part of the chat a question is about. On a chat page it is a button to that place, looked for above the message it stands in. */
function QuoteBack({ quote, find }: { quote: string; find: string }) {
  const body = <span className="line-clamp-3">{quote}</span>;
  const look = "mb-1.5 block w-full border-l-2 pl-2.5 text-left text-sm text-muted-foreground";
  if (typeof location === "undefined" || !isChatPath(parseHash(location.hash).path)) return <span className={look}>{body}</span>;
  const go = (e: MouseEvent) => {
    const asked = e.currentTarget.closest("li")?.id.replace(/^msg-/, "");
    if (asked) location.hash = withParams(parseHash(location.hash), { locate: locateParam({ kind: "quote", asked, words: find }) });
  };
  return <button type="button" onClick={go} aria-label={SAY().quoted(quote)} className={`${look} rounded-r-sm hover:text-foreground focus-ring max-sm:min-h-11`}>{body}</button>;
}

/** A sent message's text: a leading quote from the chat links back to its place, a trailing pointing line is a quiet chip; `children` renders the words. */
export function SentText({ text, children }: { text: string; children: (words: string) => ReactNode }) {
  const { text: said, pointing } = splitPointing(text);
  const quoted = splitQuote(said);
  const rest = quoted ? quoted.rest : said;
  if (!pointing && !quoted) return <>{children(text)}</>;
  return (
    <>
      {quoted && <QuoteBack quote={quoted.quote} find={quoted.find} />}
      {rest && children(rest)}
      {pointing && <Pointed pointing={pointing} />}
    </>
  );
}

function Pointed({ pointing }: { pointing: NonNullable<ReturnType<typeof splitPointing>["pointing"]> }) {
  const t = SAY();
  const lead = !pointing.sure ? t.maybe : pointing.role === "task" ? t.about : t.pointing;
  return (
    <span className="mt-1 flex justify-end">
      <span title={shownLabel(pointing.role, pointing.line)} className={`${CHIP} px-2`}>
        <MousePointer2 aria-hidden className="size-3 flex-none" />
        <span className="truncate">{lead}: {shownLabel(pointing.role, pointing.label)}</span>
      </span>
    </span>
  );
}
