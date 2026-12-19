import { Fragment, useEffect, useState, type ReactNode } from "react";
import { useDockOrder } from "@/lib/workspace.dock.reorder.ts";
import type { Board } from "../../board/board.types.ts";
import { DockCard, RunningBody, SessionBody, dockCardDomId, runMeta, sessionMeta, type RunData, type SessionData } from "@/components/workspace.dock.cards.tsx";
import { WorkBody, workMeta } from "@/components/workspace.dock.work.tsx";
import { ThreadsBody } from "@/components/workspace.dock.threads.tsx";
import { BrowserCard } from "@/components/workspace.dock.browser.tsx";
import { ContactsBody } from "@/components/workspace.dock.contacts.tsx";
import { TeamCard, teamMeta } from "@/components/workspace.dock.team.tsx";
import { RemindersCard } from "@/components/workspace.dock.reminders.tsx";
import { JobsCard } from "@/components/workspace.dock.jobs.tsx";
import { NotesCard } from "@/components/workspace.dock.notes.tsx";
import { LearningCard } from "@/components/workspace.dock.learning.tsx";
import { TelegramCard } from "@/components/workspace.dock.telegram.tsx";
import { NextUpCard } from "@/components/workspace.dock.next.tsx";
import { ChatAttachments } from "@/components/chat.attachments.list.tsx";
import { DockResizeHandle, useDockWidth } from "@/components/dock.resize.tsx";
import { ExpandedOverlay } from "@/components/dock.expand.tsx";
import { ExpandedBody } from "@/components/dock.expanded.body.tsx";
import { ViewToggle } from "@/components/files.toolbar.tsx";
import type { TeamProps } from "@/components/workspace.team.tsx";
import type { LocateTarget } from "@/lib/chat.locate.ts";
import { useFilesPrefs } from "@/lib/files.view.ts";
import { OverviewHeader } from "@/components/workspace.dock.customize.tsx";
import { CHAT_MIN_PX, DOCK_CARD_TITLES as TITLES, DOCK_ID, readCollapsed, writeCollapsed, type DockCardId } from "@/lib/workspace.layout.ts";

/** What the dock shows: the team (a plain Claude chat has none), what runs, the session's numbers and the Work board's summary. */
export interface DockData {
  team?: TeamProps;
  run: RunData;
  session: SessionData;
  board: Board | null;
  onOpenBoard: () => void;
  /** The chat whose images the Files card lists; `refresh` changes when a message or tool result came in; `onLocate` shows an image in the chat. */
  files?: { managerId: string; refresh: unknown; onLocate?: (t: LocateTarget) => void };
}

/** Scrolls the Running card into view, opens it and puts the focus on its title row. */
export function focusRunningCard(): void {
  const card = document.getElementById(dockCardDomId("running"));
  if (!(card instanceof HTMLDetailsElement)) return;
  card.open = true;
  card.scrollIntoView({ block: "nearest", behavior: matchMedia("(prefers-reduced-motion: reduce)").matches ? "auto" : "smooth" });
  card.querySelector("summary")?.focus({ preventScroll: true });
}

/** An explicit request to focus the Running card, and the callback once it is done. */
interface DockFocus { focus?: boolean; onFocused?: () => void }

/**
 * The Overview's title row with Customize widgets, then the widgets (cards) the owner did not hide, collapsible one by one (the choice is remembered); each can expand into a large layer (docked only: the drawer is modal already).
 * `focus` (an explicit request) moves the focus to the Running card once.
 */
function DockCards({ docked, focus, onFocused, ...data }: DockData & DockFocus & { docked: boolean }) {
  const { team, run, session, board, onOpenBoard, files } = data;
  const [collapsed, setCollapsed] = useState(readCollapsed);
  const [expanded, setExpanded] = useState<DockCardId | null>(null);
  const filesPrefs = useFilesPrefs();
  // One frame later: in the drawer the dialog opens after its children mount, and a closed dialog cannot take focus.
  useEffect(() => {
    if (!focus) return;
    const f = requestAnimationFrame(() => { focusRunningCard(); onFocused?.(); });
    return () => cancelAnimationFrame(f);
  }, [focus, onFocused]);
  const toggle = (id: DockCardId, open: boolean) => setCollapsed((c) => {
    const next = open ? c.filter((x) => x !== id) : [...c, id];
    writeCollapsed(next);
    return next;
  });
  const { order, hidden, reorderFor, step, show, reset, changed } = useDockOrder();
  const available = order.filter((id) => (id === "team" ? !!team : id === "files" ? !!files : true));
  const shown = available.filter((id) => !hidden.includes(id));
  const card = (id: DockCardId) => ({ id, collapsed: collapsed.includes(id), onToggle: toggle, onExpand: docked ? () => setExpanded(id) : undefined, reorder: reorderFor(id, shown) });
  const viewToggle = <ViewToggle view={filesPrefs.view} onChange={filesPrefs.setView} />;
  const cards: Record<DockCardId, ReactNode> = {
    team: team && <DockCard {...card("team")} title={TITLES.team} meta={teamMeta(team.bots)} flush><TeamCard {...team} /></DockCard>,
    running: <DockCard {...card("running")} title={TITLES.running} meta={runMeta(run)}><RunningBody run={run} /></DockCard>,
    browser: <BrowserCard {...card("browser")} />,
    session: <DockCard {...card("session")} title={TITLES.session} meta={sessionMeta(session)}><SessionBody session={session} /></DockCard>,
    work: <DockCard {...card("work")} title={TITLES.work} meta={workMeta(board)}><WorkBody board={board} onOpenBoard={onOpenBoard} /></DockCard>,
    files: files && <DockCard {...card("files")} title={TITLES.files} actions={viewToggle}><ChatAttachments managerId={files.managerId} refresh={files.refresh} onLocate={files.onLocate} prefs={filesPrefs} inDrawer={!docked} /></DockCard>,
    threads: <DockCard {...card("threads")} title={TITLES.threads}><ThreadsBody /></DockCard>,
    contacts: <DockCard {...card("contacts")} title={TITLES.contacts}><ContactsBody /></DockCard>,
    nextup: <NextUpCard {...card("nextup")} onExpand={undefined} title={TITLES.nextup} board={board} />,
    reminders: <RemindersCard {...card("reminders")} title={TITLES.reminders} />,
    jobs: <JobsCard {...card("jobs")} title={TITLES.jobs} />,
    notes: <NotesCard {...card("notes")} title={TITLES.notes} />,
    learning: <LearningCard {...card("learning")} title={TITLES.learning} />,
    telegram: <TelegramCard {...card("telegram")} title={TITLES.telegram} />,
  };
  return (
    <>
      <OverviewHeader widgets={available} hidden={hidden} onShow={show} onMove={(id, delta) => step(id, delta, available)} onReset={reset} changed={changed} />
      {shown.map((id) => <Fragment key={id}>{cards[id]}</Fragment>)}
      {shown.length === 0 && <p className="text-xs text-muted-foreground">All widgets are hidden. Use Customize widgets to show them again.</p>}
      {expanded && (
        <ExpandedOverlay id={expanded} title={TITLES[expanded]} onClose={() => setExpanded(null)} actions={expanded === "files" ? viewToggle : undefined}>
          <ExpandedBody id={expanded} data={{ team, run, session, board, onOpenBoard, files }} files={filesPrefs} />
        </ExpandedOverlay>
      )}
    </>
  );
}

/**
 * The chat's dock: a vertical list of cards for what crowded the top bar and the bottom strip. `docked` makes it the `aside` in the
 * gutter beside the chat (280 px, or the width the owner dragged its left edge to); otherwise it is the plain body of the drawer.
 * Both carry the id the status line and the Activity button control.
 */
export function ChatDock({ docked, focus, onFocused, ...data }: DockData & DockFocus & { docked: boolean }) {
  const size = useDockWidth();
  const cards = <DockCards {...data} docked={docked} focus={focus} onFocused={onFocused} />;
  if (!docked) return <div id={DOCK_ID} className="flex flex-col gap-3 p-4">{cards}</div>;
  return (
    <div style={{ width: size.width, maxWidth: `calc(100% - ${CHAT_MIN_PX}px)` }} className="relative flex min-h-0 flex-none">
      <aside id={DOCK_ID} aria-label="Overview" className="flex min-h-0 w-full min-w-0 flex-col gap-3 overflow-y-auto border-l p-3">{cards}</aside>
      <DockResizeHandle width={size.width} onChange={size.set} onReset={size.reset} />
    </div>
  );
}
