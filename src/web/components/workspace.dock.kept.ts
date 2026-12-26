// What the Overview keeps of a chat over a reload and a visit elsewhere, so it is drawn as he left it while the reads are out (T-1774).
import { useEffect } from "react";
import type { Board } from "../../board/board.types.ts";
import { progressOf } from "@/components/workspace.dock.progress.tsx";
import { useHeld } from "@/lib/held.use.ts";
import { heldName } from "@/lib/workspace.dock.read.ts";
import type { DockFacts } from "@/lib/workspace.dock.rule.ts";
import type { DockCardId } from "@/lib/workspace.layout.ts";

/** The board as it may be shown before it is read again: what ran is not said to run now, and it holds no live run and no debt. */
export function calmBoard(b: Board): Board {
  const shown = progressOf(b.journeys);
  return {
    managerId: b.managerId, at: b.at, now: [], debt: [], card: null, topics: b.topics,
    steps: b.steps.map((s) => (s.state === "doing" ? { ...s, state: "next" } : s)),
    journeys: shown && [{ ...shown, state: "next", steps: [], events: [], work: undefined }],
  };
}

/** The live board, or the last one of this chat while it is not read; `keptAt`: when that one was read, null for the live board. */
export function useKeptBoard(chat: string | undefined, live: Board | null): { board: Board | null; keptAt: number | null } {
  const { data, okAt, hold } = useHeld<Board>(chat ? heldName("ui:dock.board", chat) : null);
  useEffect(() => { if (live) hold(calmBoard(live)); }, [live, hold]);
  return live ? { board: live, keptAt: null } : { board: data ?? null, keptAt: okAt ?? null };
}

const NONE: readonly DockCardId[] = [];

/** The cards of this chat that were blocks when they were last read. `note` is told what is so now; a card not read yet keeps what is known of it. */
export function useKeptBlocks(chat: string | undefined) {
  const { data: was = NONE, hold } = useHeld<readonly DockCardId[]>(chat ? heldName("ui:dock.blocks", chat) : null);
  const note = (cards: readonly { id: DockCardId; facts: DockFacts; block: boolean }[]) => {
    const read = cards.filter(({ facts }) => !facts.unread && !facts.loading);
    const next = [...was.filter((id) => !read.some((c) => c.id === id)), ...read.filter((c) => c.block).map((c) => c.id)].sort();
    if (next.join() !== was.join()) hold(next);
  };
  return { was, note };
}
