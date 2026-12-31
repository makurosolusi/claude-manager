// Where the owner's Telegram conversations stand: first in the Messages card, and in the card's large layer.
import { useCallback, useEffect, useId, useLayoutEffect, useRef, useState, type KeyboardEvent, type ReactNode, type RefObject } from "react";
import { createPortal } from "react-dom";
import { MessagesSquare } from "lucide-react";
import type { ChatsState } from "../../chats/chats.types.ts";
import { TAP } from "@/components/card.actions.tsx";
import { ChatsConnect, type ChatsConnectProps } from "@/components/chats.connect.tsx";
import { ChatsHeading, ChatsList, type ChatsListProps } from "@/components/chats.list.tsx";
import { ChatsThread, type ChatsThreadProps } from "@/components/chats.thread.tsx";
import { EmptyState } from "@/components/empty.state.tsx";
import { PeopleHidden } from "@/components/people.list.tsx";
import { SHOW_MORE_PANEL, SHOW_MORE_WIDGET } from "@/components/show.more.tsx";
import { LINK } from "@/components/workspace.dock.messages.tsx";
import { CHATS_SAY } from "@/lib/chats.say.ts";
import { rowsOf, type ChatsStore, type ChatsView } from "@/lib/chats.store.ts";
import { chatsStore, useChats } from "@/lib/chats.use.ts";
import { cn } from "@/lib/cn.ts";
import { useHeld } from "@/lib/held.use.ts";
import { Z } from "@/lib/layers.ts";
import { layerTakesEscape } from "@/lib/lightbox.keys.ts";
import { clock } from "@/lib/people.words.ts";
import { SELECTED_FILL } from "@/lib/selected.style.ts";
import type { DockCardId } from "@/lib/workspace.layout.ts";

function troubleLine({ why, until }: Extract<ChatsState, { step: "trouble" }>): string {
  const t = CHATS_SAY();
  if (why === "wait") return until === null ? t.waitSoon : t.wait(clock(until));
  return why === "offline" ? t.offline : t.failed;
}
const Quiet = ({ children }: { children: string }) => <p role="status" className="text-xs text-muted-foreground">{children}</p>;

/** The conversations, or what stands in their place; null where nothing may be said of them: this page may not see them, or it is not known yet. */
function firstPart({ view, store, ...list }: Omit<ChatsListProps, "state">): ReactNode {
  const { state, trouble } = view;
  const t = CHATS_SAY();
  if (trouble?.kind === "privacy") return <PeopleHidden />;
  if (trouble?.kind === "watched") return <p role="status" className="text-xs text-muted-foreground">{t.watched}{" "}<a href="#/browser" className={cn(LINK, TAP)}>{t.showBrowsers}</a></p>;
  if (!state || trouble?.kind === "absent") return null;
  if (state.step === "ready") return <ChatsList state={state} view={view} store={store} {...list} />;
  const connect = (s: ChatsConnectProps["state"]) => <ChatsConnect state={s} onLink={store.link} onPassword={store.password} onCancel={store.unlink} />;
  if (state.step !== "connecting" && !(state.step === "trouble" && state.linked)) return connect(state);
  // Linked, but no list: the way out stands above the reason.
  return (
    <section aria-label={t.title} data-drive="private" className="flex min-w-0 flex-col gap-1">
      <ChatsHeading store={store} />
      {state.step === "connecting" ? <Quiet>{t.connecting}</Quiet> : state.why === "app" ? connect(state) : <Quiet>{troubleLine(state)}</Quiet>}
    </section>
  );
}

/** The conversation `here` was left: its row takes the focus, or the first one when it is on another page now. */
function useWayBack(here: string | null, view: ChatsView, mains: Map<string, HTMLElement>): void {
  const was = useRef(here);
  useLayoutEffect(() => {
    const from = was.current;
    was.current = here;
    // Still open: the large layer took it over, and the focus with it.
    if (from === null || here !== null || view.thread) return;
    (mains.get(from) ?? mains.values().next().value)?.focus();
  });
}

/** The open conversation. The focus comes along when it was in the list, which is hidden or covered now. */
function Conversation({ list, className, ...thread }: ChatsThreadProps & { list: RefObject<HTMLElement | null>; className?: string }) {
  const box = useRef<HTMLDivElement>(null);
  const returned = !!thread.view.thread?.returned;
  const typing = useRef<HTMLElement | null>(null);
  useLayoutEffect(() => {
    const at = document.activeElement as HTMLElement | null;
    if (list.current?.contains(at)) box.current?.focus({ preventScroll: true });
    typing.current = returned && at && (at.isContentEditable || ["INPUT", "TEXTAREA"].includes(at.nodeName)) ? at : null;
  }, [list, returned]);
  // It came back by itself and its typing box took the focus: what he types elsewhere must not land in a chat.
  useEffect(() => { typing.current?.focus({ preventScroll: true }); }, [returned]);
  const onKeyDown = (e: KeyboardEvent<HTMLDivElement>) => {
    if (e.target !== e.currentTarget || !layerTakesEscape(e)) return; // inside it the conversation has its own Escape
    e.preventDefault();
    thread.onBack?.();
  };
  return <div ref={box} tabIndex={-1} data-drive="private" onKeyDown={onKeyDown} className={cn("min-h-0 min-w-0 outline-hidden", className)}><ChatsThread {...thread} /></div>;
}

/** Lies over the whole drawer: what is under it cannot be reached, and an Escape leaves this and not the drawer. */
function Cover({ drawer, onBack, children }: { drawer: HTMLElement; onBack: () => void; children: ReactNode }) {
  const box = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const under = [...drawer.children].filter((el): el is HTMLElement => el !== box.current && !(el as HTMLElement).inert);
    for (const el of under) el.inert = true;
    // With the focus on nothing, or the phone's own "back", no key is heard: the drawer is asked to close at once.
    const onCancel = (e: Event) => {
      if (e.target !== drawer) return;
      e.preventDefault();
      e.stopImmediatePropagation();
      onBack();
    };
    drawer.addEventListener("cancel", onCancel, true);
    return () => {
      drawer.removeEventListener("cancel", onCancel, true);
      for (const el of under) el.inert = false;
    };
  }, [drawer, onBack]);
  return createPortal(<div ref={box} data-chats-cover="" className={cn("absolute inset-0 bg-background", Z.overlay)}>{children}</div>, drawer);
}

/** The inside of the Messages card: the conversations over `children`, or the one he opened. Without anything to say, `children` alone. */
export function ChatsCard({ store = chatsStore, children }: { store?: ChatsStore; children: ReactNode }) {
  const view = useChats(false, store); // the card around it keeps them fresh
  const layer = useHeld<DockCardId | null>("ui:dock.expanded");
  const large = layer.data === "telegram";
  const [mains] = useState(() => new Map<string, HTMLElement>());
  const list = useRef<HTMLDivElement>(null);
  /** The drawer this card stands in; null in the column. */
  const [drawer, setDrawer] = useState<HTMLElement | null>(null);
  const place = useCallback((el: HTMLDivElement | null) => { list.current = el; if (el) setDrawer(el.closest("dialog")); }, []);
  const here = large ? null : view.thread?.chat ?? null;
  useWayBack(here, view, mains);
  // In the drawer the large layer would lie behind it: this place takes the conversation then.
  const open = (chat: string) => { if (large) layer.hold(null); store.open(chat); };
  const first = firstPart({ view, store, size: SHOW_MORE_WIDGET, onOpen: open, mains });
  if (!first && here === null) return <>{children}</>;
  const thread = { view, store, list, onBack: store.back };
  return (
    <>
      {/* Hidden, not gone: he comes back to the same page of it. */}
      <div ref={place} className={here !== null && !drawer ? "hidden" : "flex min-w-0 flex-col gap-2"}>{first}{children}</div>
      {here !== null && (drawer
        ? <Cover drawer={drawer} onBack={store.back}><Conversation {...thread} className="h-full" /></Cover>
        : <Conversation {...thread} className="h-[min(26rem,70dvh)]" onExpand={() => layer.hold("telegram")} />)}
    </>
  );
}

/** The same first part for the large layer while there is no list to stand in it. */
export function ChatsNotice({ view, store = chatsStore }: { view: ChatsView; store?: ChatsStore }) {
  const [mains] = useState(() => new Map<string, HTMLElement>());
  const first = firstPart({ view, store, size: SHOW_MORE_PANEL, onOpen: (chat) => store.open(chat), mains });
  return first && <div className="pb-2">{first}</div>;
}

const PARTS = ["mine", "bot"] as const;
type Part = (typeof PARTS)[number];
const KEYS: Record<string, (at: number) => number> = { ArrowRight: (at) => (at + 1) % PARTS.length, ArrowLeft: (at) => (at + PARTS.length - 1) % PARTS.length, Home: () => 0, End: () => PARTS.length - 1 };

function PartSwitch({ value, onChange, panel }: { value: Part; onChange: (part: Part) => void; panel: string }) {
  const t = CHATS_SAY();
  const tabs = useRef<Partial<Record<Part, HTMLButtonElement | null>>>({});
  const onKeyDown = (e: KeyboardEvent) => {
    const to = KEYS[e.key]?.(PARTS.indexOf(value));
    if (to === undefined) return;
    e.preventDefault();
    onChange(PARTS[to]!);
    tabs.current[PARTS[to]!]?.focus();
  };
  return (
    <div role="tablist" aria-label={t.parts} onKeyDown={onKeyDown} className="inline-flex max-w-full shrink-0 self-start rounded-md bg-foreground/[0.04] p-0.5">
      {PARTS.map((part) => (
        <button key={part} ref={(el) => { tabs.current[part] = el; }} type="button" role="tab" aria-selected={part === value} aria-controls={panel} tabIndex={part === value ? 0 : -1} onClick={() => onChange(part)}
          className={cn("focus-ring h-10 flex-1 rounded-sm px-3 text-sm font-medium whitespace-nowrap max-sm:min-h-11 sm:h-7 pointer-coarse:min-h-11", part === value ? SELECTED_FILL : "text-muted-foreground hover:text-foreground")}>
          {part === "mine" ? t.title : t.bot}
        </button>
      ))}
    </div>
  );
}

/** The large layer once his Telegram is linked: his conversations, or `bot`. */
export function ChatsPanel({ view, store = chatsStore, bot }: { view: ChatsView; store?: ChatsStore; bot: ReactNode }) {
  const t = CHATS_SAY();
  const id = useId();
  const [part, setPart] = useState<Part>("mine");
  const [mains] = useState(() => new Map<string, HTMLElement>());
  const list = useRef<HTMLDivElement>(null);
  const here = part === "mine" ? view.thread?.chat ?? null : null;
  useWayBack(here, view, mains);
  return (
    <div className="flex h-[min(80dvh,48rem)] min-h-0 min-w-0 flex-col gap-2">
      <PartSwitch value={part} onChange={setPart} panel={id} />
      {part === "bot" ? <div id={id} role="tabpanel" aria-label={t.bot} className="flex min-h-0 min-w-0 flex-1 flex-col gap-2 overflow-y-auto">{bot}</div> : (
        <div id={id} role="tabpanel" aria-label={t.title} data-drive="private" className="@container min-h-0 min-w-0 flex-1 overflow-hidden rounded-lg border bg-background">
          <div className="flex h-full min-h-0">
            <div ref={list} className={cn("w-full min-w-0 overflow-y-auto p-2 @3xl:block @3xl:w-80 @3xl:shrink-0 @3xl:border-r @5xl:w-96", here !== null && "hidden")}>
              {firstPart({ view, store, size: SHOW_MORE_PANEL, onOpen: (chat) => store.open(chat), current: here, mains })}
            </div>
            {here !== null ? <Conversation view={view} store={store} list={list} onBack={store.back} backClass="@3xl:hidden" className="h-full flex-1" />
              : rowsOf(view.state).length > 0 && <div className="hidden min-w-0 flex-1 items-center justify-center bg-muted/50 @3xl:flex"><EmptyState size="compact" icon={MessagesSquare} title={t.pick} line={t.pickLine} /></div>}
          </div>
        </div>
      )}
    </div>
  );
}
