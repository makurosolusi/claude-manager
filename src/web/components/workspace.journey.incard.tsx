// The steps and helpers of a request inside its live card in the chat, and the way the strip above the chat leads there.
import { createContext, useContext, useEffect, useMemo, useRef, useState, useSyncExternalStore, type ReactNode } from "react";
import { flushSync } from "react-dom";
import { ChevronRight } from "lucide-react";
import type { Journey } from "../../board/journey.types.ts";
import { TAP, TAP_SPACE } from "@/components/card.actions.tsx";
import { hasCardDetails, JourneyDetails } from "@/components/workspace.journey.details.tsx";
import { FOCUS } from "@/components/workspace.header.tsx";
import { cn } from "@/lib/cn.ts";
import { NOW_TICK_MS, useNow } from "@/lib/now.ts";
import { spotlight } from "@/lib/spotlight.ts";
import { words } from "../../lang/lang.ts";

const SAY = words({ details: "Details" }, { details: "Rincian" });

const Requests = createContext<{ chat: string; journeys: readonly Journey[] | undefined; teamed: boolean } | null>(null);
// Apart from the requests: it is another element on every render, and only an opened card reads it.
const Team = createContext<ReactNode>(undefined);

/** What the cards under `children` can open. Cards read it directly, so a change in one request draws no chat row again. */
export function CardJourneys({ chat, journeys, team, children }: { chat: string; journeys: readonly Journey[] | undefined; team?: ReactNode; children: ReactNode }) {
  const teamed = !!team;
  const value = useMemo(() => ({ chat, journeys, teamed }), [chat, journeys, teamed]);
  return <Requests.Provider value={value}><Team.Provider value={team}>{children}</Team.Provider></Requests.Provider>;
}

/** The cards drawn in a chat now, each with what brings it up. Replaced, never changed, so React sees a change. */
let drawn: ReadonlyMap<string, () => void> = new Map();
const listeners = new Set<() => void>();
const listen = (on: () => void) => { listeners.add(on); return () => { listeners.delete(on); }; };
const read = () => drawn;
function put(key: string, show: (() => void) | null): void {
  const next = new Map(drawn);
  if (show) next.set(key, show);
  else next.delete(key);
  drawn = next;
  for (const on of listeners) on();
}
const cardKey = (chat: string, request: number) => `card:${chat}:${request}`;

/** For a request of `chat`: what brings up its card, or undefined while the page draws none. */
export function useDrawnCards(chat: string): (request: number) => (() => void) | undefined {
  const cards = useSyncExternalStore(listen, read, read);
  return (request) => cards.get(cardKey(chat, request));
}

const CardTeam = (): ReactNode => useContext(Team) ?? null;

function Opened({ j, name, hidePaths }: { j: Journey; name: string | undefined; hidePaths: boolean | undefined }) {
  const [allEvents, setAllEvents] = useState(false);
  const now = useNow(NOW_TICK_MS);
  return <JourneyDetails inCard j={j} name={name} hidePaths={hidePaths} now={now} ask={null} allEvents={allEvents} onToggleAll={() => setAllEvents((a) => !a)} team={<CardTeam />} />;
}

/** The `details` of a request's card: folded until he opens it, here or from the strip. */
export function CardDetails({ request, name, hidePaths }: { request: number; name: string | undefined; hidePaths: boolean | undefined }) {
  const page = useContext(Requests);
  const chat = page?.chat;
  const j = page?.journeys?.find((x) => x.requestId === request);
  const [open, setOpen] = useState(false);
  const root = useRef<HTMLDivElement>(null);
  const toggle = (next: boolean) => {
    const box = root.current?.closest?.(".overflow-y-auto");
    flushSync(() => setOpen(next));
    // Tells the chat where he stands now, before it follows the grown content to its end and moves what he reads.
    box?.dispatchEvent(new Event("scroll"));
  };
  useEffect(() => {
    if (chat === undefined) return;
    const key = cardKey(chat, request);
    put(key, () => {
      const card = root.current?.closest<HTMLElement>("[data-request-card]");
      if (!card) return;
      card.dataset.spot = key;
      // First the scroll, to the card as it stands; the details then open below its head.
      void spotlight(key);
      toggle(true);
    });
    return () => put(key, null);
  }, [chat, request]);
  if (chat === undefined) return null;
  const offered = !!j && (page!.teamed || hasCardDetails(j));
  return (
    <div ref={root} className={offered ? "flex min-w-0 flex-col" : "hidden"}>
      {offered && (
        <button type="button" aria-expanded={open} onClick={() => toggle(!open)} className={cn(TAP, TAP_SPACE, "inline-flex cursor-pointer items-center gap-1 self-start rounded-sm text-xs text-muted-foreground hover:text-foreground", FOCUS)}>
          <ChevronRight aria-hidden className={cn("size-4 motion-safe:transition-transform", open && "rotate-90")} />{SAY().details}
        </button>
      )}
      {/* The card has its own padding at the sides. */}
      {offered && open && <div className="-mx-3"><Opened j={j} name={name} hidePaths={hidePaths} /></div>}
    </div>
  );
}
