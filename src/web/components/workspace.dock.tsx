import { useEffect, useState } from "react";
import type { Board } from "../../board/board.types.ts";
import { DockCard, RunningBody, SessionBody, WorkBody, dockCardDomId, runMeta, sessionMeta, workMeta, type RunData, type SessionData } from "@/components/workspace.dock.cards.tsx";
import { TeamView, type TeamProps } from "@/components/workspace.team.tsx";
import { DOCK_ID, readCollapsed, writeCollapsed, type DockCardId } from "@/lib/workspace.layout.ts";
import { plural } from "@/lib/format.ts";

/** What the dock shows: the team (a plain Claude chat has none), what runs, the session's numbers and the Work board's summary. */
export interface DockData {
  team?: TeamProps;
  run: RunData;
  session: SessionData;
  board: Board | null;
  onOpenBoard: () => void;
}

/** Scrolls the Running card into view, opens it and puts the focus on its title row. */
export function focusRunningCard(): void {
  const card = document.getElementById(dockCardDomId("running"));
  if (!(card instanceof HTMLDetailsElement)) return;
  card.open = true;
  card.scrollIntoView({ block: "nearest", behavior: matchMedia("(prefers-reduced-motion: reduce)").matches ? "auto" : "smooth" });
  card.querySelector("summary")?.focus({ preventScroll: true });
}

/** The cards, collapsible one by one (the choice is remembered); `focusN` > 0 focuses the Running card on mount and at every change. */
function DockCards({ team, run, session, board, onOpenBoard, focusN }: DockData & { focusN: number }) {
  const [collapsed, setCollapsed] = useState(readCollapsed);
  // One frame later: in the drawer the dialog opens after its children mount, and a closed dialog cannot take focus.
  useEffect(() => { if (focusN > 0) { const f = requestAnimationFrame(focusRunningCard); return () => cancelAnimationFrame(f); } }, [focusN]);
  const toggle = (id: DockCardId, open: boolean) => setCollapsed((c) => {
    const next = open ? c.filter((x) => x !== id) : [...c, id];
    writeCollapsed(next);
    return next;
  });
  const card = (id: DockCardId) => ({ id, collapsed: collapsed.includes(id), onToggle: toggle });
  const busy = team ? team.bots.filter((b) => b.state === "working").length : 0;
  return (
    <>
      {team && (
        <DockCard {...card("team")} title="Team" meta={`${plural(team.bots.length, "bot")}${busy ? ` · ${busy} working` : ""}`} flush>
          <TeamView {...team} className="w-full" />
        </DockCard>
      )}
      <DockCard {...card("running")} title="Running" meta={runMeta(run)}><RunningBody run={run} /></DockCard>
      <DockCard {...card("session")} title="Session" meta={sessionMeta(session)}><SessionBody session={session} /></DockCard>
      <DockCard {...card("work")} title="Work" meta={workMeta(board)}><WorkBody board={board} onOpenBoard={onOpenBoard} /></DockCard>
    </>
  );
}

/**
 * The chat's dock: a vertical list of cards for what crowded the top bar and the bottom strip. `docked` makes it the 280 px `aside` in the
 * gutter beside the chat; otherwise it is the plain body of the drawer. Both carry the id the status line and the Activity button control.
 */
export function ChatDock({ docked, focusN = 0, ...data }: DockData & { docked: boolean; focusN?: number }) {
  const cards = <DockCards {...data} focusN={focusN} />;
  if (!docked) return <div id={DOCK_ID} className="flex flex-col gap-3 p-4">{cards}</div>;
  return <aside id={DOCK_ID} aria-label="Team and status" className="flex min-h-0 w-70 flex-none flex-col gap-3 overflow-y-auto border-l p-3">{cards}</aside>;
}
