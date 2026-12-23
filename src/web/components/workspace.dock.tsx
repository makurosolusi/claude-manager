import { useEffect, useRef, useState, type RefObject } from "react";
import type { Board } from "../../board/board.types.ts";
import { DockCard, dockCardDomId, type CardView } from "@/components/workspace.dock.cards.tsx";
import { nowCard, type RunData } from "@/components/workspace.dock.now.tsx";
import { useElsewhere } from "@/components/workspace.dock.elsewhere.tsx";
import { SessionLine } from "@/components/workspace.dock.session.tsx";
import { WorkBody, workCount, workMeta, workSummary } from "@/components/workspace.dock.work.tsx";
import { useBrowserCard } from "@/components/workspace.dock.browser.tsx";
import { NextLine, useComingCard, type NextThing } from "@/components/workspace.dock.coming.tsx";
import { useImagesCard, type ImagesData } from "@/components/workspace.dock.images.tsx";
import { useNotesCard } from "@/components/workspace.dock.notes.tsx";
import { useLearningCard } from "@/components/workspace.dock.learning.tsx";
import { usePeopleCard } from "@/components/workspace.dock.people.tsx";
import { useSinceCard } from "@/components/workspace.dock.since.tsx";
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
    quiet: "All quiet here.", overview: "Overview", loading: "Loading…", allHidden: "All widgets are hidden. Use Customize widgets to show them again.",
    gone: (at: string | null) => `claude-manager does not answer. ${at ? `This is as of ${at}.` : "Nothing could be read yet."} Trying again…`,
  },
  {
    quiet: "Semua tenang.", overview: "Ringkasan", loading: "Memuat…", allHidden: "Semua widget disembunyikan. Buka Atur widget untuk menampilkannya lagi.",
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
  /** The project folder of this chat: whose notes count as written "here". */ root?: string;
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
function useCards(data: DockData, off: (id: DockCardId) => boolean, kept: readonly DockCardId[], docked: boolean) {
  const { team, run, board, onOpenBoard, files } = data;
  const prefs = useFilesPrefs();
  const work = board && workSummary(board);
  const needs = useNeedsCard({ chat: run.managerId, onLeave: data.onLeave });
  const coming = useComingCard(!off("coming"));
  const cards: Record<DockCardId, CardView> = {
    // What is only in progress is Working now's news; Work says it when nobody is seen working on it.
    work: { facts: { content: !!work && work.waiting + (run.live ? 0 : work.doing.length) > 0 }, count: workCount(board), meta: workMeta(board, workCount(board)), body: <WorkBody board={board} onOpenBoard={onOpenBoard} /> },
    needs,
    since: useSinceCard(!off("since"), run.readOnly === true),
    now: nowCard({ ...run, hints: useNowHints(!off("now") && run.bots.length > 0, run.managerId) }, team, useElsewhere(!off("now"), run.managerId)),
    coming,
    people: usePeopleCard(!off("people")),
    browser: useBrowserCard(!off("browser"), run.managerId),
    files: useImagesCard(!off("files"), files, prefs, !docked),
    notes: useNotesCard(!off("notes"), kept.includes("notes"), { chat: run.managerId, root: data.root }),
    telegram: useTelegramCard(!off("telegram"), kept.includes("telegram")),
    learning: useLearningCard(!off("learning")),
  };
  return { cards, prefs, calm: needs.calm, next: coming.next, now: coming.now, remind: coming.remind };
}

/** Nothing to look at: one calm line for the whole column, with what comes next. `said`: the line about what waits on him stands above already. */
export function QuietLine({ next, now, said = false }: { next: NextThing | null; now: number; said?: boolean }) {
  return (
    <div className="flex min-w-0 flex-col gap-0.5 px-1">
      {!said && <p role="status" className="text-sm text-muted-foreground">{SAY().quiet}</p>}
      {next && <NextLine next={next} now={now} />}
    </div>
  );
}

/** The one message when nobody answers: how old everything below is. The page tries again by itself. */
export const ServerGone = ({ since }: { since: number | null }) => (
  <p role="status" className="rounded-lg border border-tone-warning-border px-3 py-2 text-xs text-tone-warning-fg">
    {SAY().gone(since ? clockAt(since) : null)}
  </p>
);

/**
 * The Overview: its title row with this chat's numbers and Customize widgets, then the cards that have something to say. A card the
 * owner turned on or placed stays as one line; new cards join when he looks away. Cards collapse one by one (remembered) and expand into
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
  const available = order.filter((id) => id !== "files" || !!data.files);
  const visible = available.filter((id) => !hidden.includes(id));
  const { cards, prefs, calm, next, now, remind } = useCards(data, (id) => !visible.includes(id), kept, docked);
  const place = (id: DockCardId) => placeOf(cards[id].facts, kept.includes(id));
  const facts = visible.map((id) => cards[id].facts);
  const loading = facts.some((f) => f.loading);
  const gone = serverGone(facts);
  // Quiet: no card has anything, also none he hid that knows without asking (something waits on him, somebody works, a task waits).
  const quiet = !loading && !gone && visible.length > 0 && !available.some((id) => place(id) === "card" && !cards[id].facts.still && (visible.includes(id) || id === "needs" || id === "now" || id === "work"));
  // "Next: 18:00" stands in the calm line, not in a card of its own.
  const wanted = visible.filter((id) => place(id) !== "none" && !(quiet && id === "coming" && !kept.includes(id)));
  const { shown: settled, waiting, join } = useSettled(box, wanted, kept, !loading);
  const shown = visible.filter((id) => settled.includes(id));
  const unused = useUnusedWidget(box, shown, kept);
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
  const states = Object.fromEntries(visible.map((id) => [id, widgetState(shown.includes(id), waiting.includes(id), cards[id].facts.loading)]));
  return (
    <>
      <OverviewHeader widgets={["session" as DockItemId, ...available]} hidden={hidden} kept={kept} states={states} titled={docked}
        line={!hidden.includes("session") && <SessionLine chat={data.run.managerId} session={data.session} />}
        news={waiting.length} onNews={join}
        onShow={(id, on) => show(id, on)} onMove={(id, delta) => step(id, delta, available)} onReset={reset} changed={changed} />
      <p role="status" className="sr-only">{moved}</p>
      {!gone && <SuggestionLine unused={unused} onWidget={(id, on) => show(id, on, false)} />}
      {gone && <ServerGone since={gone.since} />}
      {said}
      {quiet && <QuietLine next={kept.includes("coming") ? null : next} now={now} said={!!said} />}
      {loading && !shown.length && <p role="status" className="px-1 text-xs text-muted-foreground">{t.loading}</p>}
      {shown.map((id) => (
        <DockCard key={id} id={id} title={titles[id]} count={cards[id].count} meta={cards[id].meta} head={cards[id].head} collapsed={closed(id)} onToggle={toggle}
          onExpand={docked && id !== "needs" && id !== "since" ? () => setExpanded(id) : undefined} reorder={reorderFor(id, shown)}>{cards[id].body}</DockCard>
      ))}
      {visible.includes("coming") && !shown.includes("coming") && !gone && !loading && remind}
      {visible.map((id) => cards[id].toast && <div key={id}>{cards[id].toast}</div>)}
      {visible.length === 0 && <p className="text-xs text-muted-foreground">{t.allHidden}</p>}
      {expanded && (
        <ExpandedOverlay id={expanded} title={titles[expanded]} onClose={() => setExpanded(null)} actions={expanded === "files" ? <ViewToggle view={prefs.view} onChange={prefs.setView} /> : undefined}>
          <ExpandedBody id={expanded} data={data} files={prefs} />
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
