import { useEffect, useRef, useState, type RefObject } from "react";
import type { Board } from "../../board/board.types.ts";
import { DockCard, dockCardDomId, type CardView } from "@/components/workspace.dock.cards.tsx";
import { nowCard, type RunData } from "@/components/workspace.dock.now.tsx";
import { useElsewhere } from "@/components/workspace.dock.elsewhere.tsx";
import { SessionLine } from "@/components/workspace.dock.session.tsx";
import { VideoBody } from "@/components/video.widget.tsx";
import { SITES } from "@/lib/break.site.ts";
import { findVideo, useVideo, videoSeen } from "@/lib/video.widget.ts";
import { WorkBody, workCount, workMeta, workSummary } from "@/components/workspace.dock.work.tsx";
import { useBrowserCard } from "@/components/workspace.dock.browser.tsx";
import { useComingCard } from "@/components/workspace.dock.coming.tsx";
import { useImagesCard, type ImagesData } from "@/components/workspace.dock.images.tsx";
import { useRequestsCard } from "@/components/workspace.dock.requests.tsx";
import { FIND_WORDS, useCardSearch } from "@/components/search.results.tsx";
import { useNotesCard } from "@/components/workspace.dock.notes.tsx";
import { useLearningCard } from "@/components/workspace.dock.learning.tsx";
import { usePeopleCard } from "@/components/workspace.dock.people.tsx";
import { useSinceCard } from "@/components/workspace.dock.since.tsx";
import { TokenSaverLine } from "@/components/workspace.dock.saver.tsx";
import { SuggestionLine } from "@/components/workspace.dock.suggestion.tsx";
import { useTelegramCard } from "@/components/workspace.dock.telegram.tsx";
import { useNeedsCard } from "@/components/needs.list.tsx";
import { DockResizeHandle, useDockWidth } from "@/components/dock.resize.tsx";
import { ExpandedOverlay } from "@/components/dock.expand.tsx";
import { ExpandedBody } from "@/components/dock.expanded.body.tsx";
import { ViewToggle } from "@/components/files.toolbar.tsx";
import type { TeamProps } from "@/components/workspace.team.tsx";
import { useFilesPrefs } from "@/lib/files.view.ts";
import { OverviewHeader } from "@/components/workspace.dock.customize.tsx";
import { clockAt } from "@/lib/workspace.dock.read.ts";
import { useDockOrder } from "@/lib/workspace.dock.reorder.ts";
import { placeOf, serverGone, widgetState } from "@/lib/workspace.dock.rule.ts";
import { useSettled } from "@/lib/workspace.dock.settle.ts";
import { useUnusedWidget } from "@/lib/workspace.dock.usage.ts";
import { CHAT_MIN_PX, DOCK_ID, dockTitles, readCollapsed, writeCollapsed, type DockCardId, type DockItemId } from "@/lib/workspace.layout.ts";
import { words } from "../../lang/lang.ts";
import { useNowHints } from "@/lib/workspace.now.hints.ts";
import type { SessionData } from "@/lib/workspace.session.numbers.ts";

const SAY = words(
  {
    quiet: "All quiet here.", overview: "Overview", loading: "Loading…", nothing: "Nothing now", unknown: "Not known", allHidden: "All widgets are hidden. Use Customize widgets to show them again.",
    gone: (at: string | null) => `claude-manager does not answer. ${at ? `This is as of ${at}.` : "Nothing could be read yet."} Trying again…`,
  },
  {
    quiet: "Semua tenang.", overview: "Overview", loading: "Memuat…", nothing: "Belum ada", unknown: "Belum diketahui", allHidden: "Semua widget disembunyikan. Buka Atur widget untuk menampilkannya lagi.",
    gone: (at) => `claude-manager tidak merespons. ${at ? `Ini data per ${at}.` : "Belum ada data yang bisa dibaca."} Mencoba lagi…`,
  },
);

/** What the dock shows: the team (a plain Claude chat has none), what runs, the session's numbers and the Work board's summary. */
export interface DockData {
  team?: TeamProps;
  run: RunData;
  session: SessionData;
  board: Board | null;
  onOpenBoard: () => void;
  /** Runs before a link in the Needs you card leads into a chat: the drawer steps aside. */
  onLeave?: () => void;
  files?: ImagesData;
  /** The project folder of this chat: whose notes count as written "here", and whose requests show. */ root?: string;
  hidePaths?: boolean;
  /** Opens the message box after Your requests pointed at one. */ onAsk?: () => void;
}

/** Moves the focus to what runs: the Working now card, opened; with nothing running to the column's first control, at its top. */
export function focusWorkingCard(): void {
  const card = document.getElementById(dockCardDomId("now"));
  const behavior = matchMedia("(prefers-reduced-motion: reduce)").matches ? "auto" as const : "smooth" as const;
  if (!(card instanceof HTMLDetailsElement)) { document.getElementById(DOCK_ID)?.querySelector<HTMLElement>("summary, button")?.focus({ preventScroll: true }); return; }
  card.open = true;
  card.scrollIntoView({ block: "nearest", behavior });
  card.querySelector("summary")?.focus({ preventScroll: true });
}

/** An explicit request to focus the Working now card, and the callback once it is done. */
interface DockFocus { focus?: boolean; onFocused?: () => void }

/** Every widget as the column sees it; one that is `off` (hidden by the owner) reads nothing. */
function useCards(data: DockData, off: (id: DockCardId) => boolean, docked: boolean) {
  const { team, run, board, onOpenBoard, files } = data;
  const prefs = useFilesPrefs();
  const work = board && workSummary(board);
  const needs = useNeedsCard({ chat: run.managerId, onLeave: data.onLeave });
  const coming = useComingCard(!off("coming"));
  const video = useVideo();
  const workSearch = useCardSearch(FIND_WORDS().tasks);
  const requestsSearch = useCardSearch(FIND_WORDS().requests);
  const cards: Record<DockCardId, CardView> = {
    video: { facts: { content: !!video.site, still: true }, meta: video.site ? SITES[video.site].name : "", body: <VideoBody video={video} /> },
    // What is only in progress is Working now's news; Work says it when nobody is seen working on it.
    work: { facts: { content: !!work && work.waiting + (run.live ? 0 : work.doing.length) > 0 }, count: workCount(board), meta: workMeta(board, workCount(board)), tool: board?.steps.length ? workSearch.button : undefined, body: <WorkBody search={workSearch} board={board}onOpenBoard={onOpenBoard} onAsk={run.readOnly ? undefined : data.onAsk} readOnly={run.readOnly} /> },
    requests: useRequestsCard(!off("requests"), board?.journeys, { project: data.root, hidePaths: data.hidePaths, readOnly: run.readOnly === true, onAsk: data.onAsk }, requestsSearch),
    needs,
    since: useSinceCard(!off("since"), run.readOnly === true),
    now: nowCard({ ...run, hints: useNowHints(!off("now") && run.bots.length > 0, run.managerId) }, team, useElsewhere(!off("now"), run.managerId)),
    coming,
    people: usePeopleCard(!off("people")),
    browser: useBrowserCard(!off("browser"), run.managerId),
    files: useImagesCard(!off("files"), files, prefs, !docked),
    notes: useNotesCard(!off("notes"), { chat: run.managerId, root: data.root }),
    telegram: useTelegramCard(!off("telegram")),
    learning: useLearningCard(!off("learning")),
  };
  return { cards, prefs, calm: needs.calm };
}

/** The one message when nobody answers: how old everything below is. The page tries again by itself. */
export const ServerGone = ({ since }: { since: number | null }) => (
  <p role="status" className="rounded-lg border border-tone-warning-border px-3 py-2 text-xs text-tone-warning-fg">
    {SAY().gone(since ? clockAt(since) : null)}
  </p>
);

/**
 * The Overview: its title row with this chat's numbers and Customize widgets, then every card he did not hide; one with nothing to
 * say is a closed line. New cards join when he looks away. Cards collapse one by one (remembered) and expand into
 * a large layer (docked only: the drawer is modal already). `focus` (an explicit request) moves the focus to Working now once.
 */
function DockCards({ docked, box, focus, onFocused, ...data }: DockData & DockFocus & { docked: boolean; box: RefObject<HTMLElement | null> }) {
  const [collapsed, setCollapsed] = useState(readCollapsed);
  /** Closed lines the owner opened, for this visit. */
  const [peeked, setPeeked] = useState<readonly DockCardId[]>([]);
  const [expanded, setExpanded] = useState<DockCardId | null>(null);
  // One frame later: in the drawer the dialog opens after its children mount, and a closed dialog cannot take focus.
  useEffect(() => {
    if (!focus) return;
    const f = requestAnimationFrame(() => { focusWorkingCard(); onFocused?.(); });
    return () => cancelAnimationFrame(f);
  }, [focus, onFocused]);
  const { order, hidden, kept, said: moved, reorderFor, step, show, reset, changed } = useDockOrder();
  const video = useVideo();
  useEffect(() => void findVideo(), []);
  // Asked for again: a widget he had hidden or closed shows the video he wants to see.
  useEffect(() => {
    if (!video.asked) return;
    if (hidden.includes("video")) show("video", true, false);
    if (collapsed.includes("video")) {
      const list = collapsed.filter((x) => x !== "video");
      writeCollapsed(list);
      setCollapsed(list);
    }
    videoSeen();
  }, [video.asked, hidden, collapsed, show]);
  const available = order.filter((id) => (id !== "files" || !!data.files) && (id !== "video" || !!video.site));
  const visible = available.filter((id) => !hidden.includes(id));
  const { cards, prefs, calm } = useCards(data, (id) => !visible.includes(id), docked);
  // The expanded layer's own search, apart from the card's behind it.
  const bigSearch = useCardSearch(expanded === "work" ? FIND_WORDS().tasks : FIND_WORDS().requests);
  const bigSearched = expanded === "requests" ? !!data.root : expanded === "work" && !!data.board?.steps.length;
  const place = (id: DockCardId) => placeOf(cards[id].facts, id !== "needs" || kept.includes(id));
  const facts = visible.map((id) => cards[id].facts);
  const loading = facts.some((f) => f.loading);
  const gone = serverGone(facts);
  // Quiet: no card has news, also none he hid that knows without asking (something waits on him, somebody works, a task waits).
  const quiet = !loading && !gone && visible.length > 0 && !available.some((id) => place(id) === "card" && !cards[id].facts.still && (visible.includes(id) || id === "needs" || id === "now" || id === "work"));
  const wanted = visible.filter((id) => place(id) !== "none");
  const { shown: settled, waiting, join } = useSettled(box, wanted, [...kept, "video"], !loading);
  const shown = visible.filter((id) => settled.includes(id));
  const unused = useUnusedWidget(box, shown, [...kept, "video"]);
  // The needs card gone at zero: its one line says whether that is known. The server being gone is said once for the column.
  const said = visible.includes("needs") && !shown.includes("needs") && !gone && calm;
  const t = SAY();
  const titles = dockTitles();
  const toggle = (id: DockCardId, open: boolean) => {
    if (place(id) !== "card") return setPeeked((p) => (open ? [...p, id] : p.filter((x) => x !== id)));
    setCollapsed((c) => {
      const list = open ? c.filter((x) => x !== id) : [...c, id];
      writeCollapsed(list);
      return list;
    });
  };
  const closed = (id: DockCardId) => (place(id) === "card" ? collapsed.includes(id) : !peeked.includes(id));
  /** An empty card's line: never "nothing" while that is not known. */
  const meta = (id: DockCardId) => { const f = cards[id].facts; return place(id) === "card" ? cards[id].meta : f.loading ? t.loading : f.fail ? t.unknown : cards[id].meta || t.nothing; };
  const states = Object.fromEntries(visible.map((id) => [id, widgetState(shown.includes(id) && place(id) === "card", waiting.includes(id), cards[id].facts.loading)]));
  return (
    <>
      <OverviewHeader widgets={["session" as DockItemId, ...available]} hidden={hidden} states={states} titled={docked}
        line={!hidden.includes("session") && <SessionLine chat={data.run.managerId} session={data.session} />}
        news={waiting.length} onNews={join}
        onShow={(id, on) => show(id, on)} onMove={(id, delta) => step(id, delta, available)} onReset={reset} changed={changed} />
      <p role="status" className="sr-only">{moved}</p>
      {!gone && <TokenSaverLine root={data.root} />}
      {!gone && <SuggestionLine unused={unused} onWidget={(id, on) => show(id, on, false)} />}
      {gone && <ServerGone since={gone.since} />}
      {said}
      {quiet && !said && <p role="status" className="px-1 text-sm text-muted-foreground">{t.quiet}</p>}
      {shown.map((id) => (
        <DockCard key={id} id={id} title={titles[id]} count={cards[id].count} meta={meta(id)} head={cards[id].head} action={cards[id].action} tool={cards[id].tool} collapsed={closed(id)} onToggle={toggle}
          onExpand={docked && id !== "needs" && id !== "since" && id !== "video" ? () => setExpanded(id) : undefined} reorder={reorderFor(id, shown)}>{cards[id].body}</DockCard>
      ))}
      {visible.map((id) => cards[id].toast && <div key={id}>{cards[id].toast}</div>)}
      {visible.length === 0 && <p className="text-xs text-muted-foreground">{t.allHidden}</p>}
      {expanded && (
        <ExpandedOverlay id={expanded} title={titles[expanded]} onClose={() => { setExpanded(null); bigSearch.close(); }} actions={expanded === "files" ? <ViewToggle view={prefs.view} onChange={prefs.setView} /> : bigSearched ? bigSearch.button : undefined}>
          <ExpandedBody id={expanded} data={data} files={prefs} search={bigSearch} />
        </ExpandedOverlay>
      )}
    </>
  );
}

/**
 * The chat's dock: a vertical list of cards for what crowded the top bar and the bottom strip. `docked` makes it the `aside` in the
 * gutter beside the chat (280 px, or the width the owner dragged its left edge to); otherwise it is the plain body of the drawer.
 * Both carry the id the status line and the Overview button control.
 */
export function ChatDock({ docked, focus, onFocused, ...data }: DockData & DockFocus & { docked: boolean }) {
  const size = useDockWidth();
  const box = useRef<HTMLElement>(null);
  const cards = <DockCards {...data} docked={docked} box={box} focus={focus} onFocused={onFocused} />;
  if (!docked) return <div ref={box as RefObject<HTMLDivElement>} id={DOCK_ID} className="flex flex-col gap-3 p-4">{cards}</div>;
  return (
    <div style={{ width: size.width, maxWidth: `calc(100% - ${CHAT_MIN_PX}px)` }} className="relative flex min-h-0 flex-none">
      <aside ref={box} id={DOCK_ID} aria-label={SAY().overview} className="flex min-h-0 w-full min-w-0 flex-col gap-3 overflow-y-auto border-l p-3">{cards}</aside>
      <DockResizeHandle width={size.width} onChange={size.set} onReset={size.reset} />
    </div>
  );
}
